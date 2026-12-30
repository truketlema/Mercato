import crypto from 'crypto';
import { Response, Router } from 'express';
import { SqliteStore } from '../db';
import { requireInternalKey } from '../internalAuth';
import { localizedError } from '../locale';
import { NotificationEmailRecord } from '../types';
import { AuthenticatedRequest, IAuthService } from './authService';

export interface SendOrderEmailInput {
  orderId: string;
  orderNumber: string;
  recipientEmail: string;
  recipientName: string;
  eventType: NotificationEmailRecord['eventType'];
  subject: string;
  bodyText: string;
}

export interface INotificationService {
  router: Router;
  sendOrderEmail(input: SendOrderEmailInput): Promise<NotificationEmailRecord> | NotificationEmailRecord;
  listEmailsForRecipient(
    recipientEmail: string,
    filters?: { eventType?: string; search?: string },
  ): NotificationEmailRecord[];
}

interface NotificationRow {
  id: string;
  message_id: string;
  order_id: string | null;
  order_number: string | null;
  recipient_email: string;
  recipient_name: string;
  sender_email: string;
  subject: string;
  event_type: NotificationEmailRecord['eventType'];
  body_text: string;
  is_read: number;
  created_at: string;
}

function mapNotification(row: NotificationRow): NotificationEmailRecord {
  return {
    id: row.id,
    messageId: row.message_id,
    orderId: row.order_id,
    orderNumber: row.order_number,
    recipientEmail: row.recipient_email,
    recipientName: row.recipient_name,
    senderEmail: row.sender_email,
    subject: row.subject,
    eventType: row.event_type,
    bodyText: row.body_text,
    isRead: Boolean(row.is_read),
    createdAt: row.created_at,
  };
}

export class NotificationService implements INotificationService {
  readonly router: Router;

  constructor(
    private readonly db: SqliteStore,
    private readonly auth: Pick<IAuthService, 'requireAuth' | 'requireAdmin'>,
  ) {
    this.router = Router();
    this.registerRoutes();
  }

  sendOrderEmail(input: SendOrderEmailInput): NotificationEmailRecord {
    const id = `notif-${crypto.randomUUID().slice(0, 10)}`;
    const messageId = `<${input.orderNumber.toLowerCase()}-${Date.now().toString(36)}@notifications.mercato.local>`;
    const createdAt = new Date().toISOString();
    const normalizedRecipient = input.recipientEmail.trim().toLowerCase();

    this.db.run(
      `INSERT INTO notifications (
        id, message_id, order_id, order_number, recipient_email,
        recipient_name, sender_email, subject, event_type, body_text, is_read, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'orders@mercato.local', ?, ?, ?, 0, ?)`,
      [
        id,
        messageId,
        input.orderId,
        input.orderNumber,
        normalizedRecipient,
        input.recipientName,
        input.subject,
        input.eventType,
        input.bodyText,
        createdAt,
      ],
    );

    return {
      id,
      messageId,
      orderId: input.orderId,
      orderNumber: input.orderNumber,
      recipientEmail: normalizedRecipient,
      recipientName: input.recipientName,
      senderEmail: 'orders@mercato.local',
      subject: input.subject,
      eventType: input.eventType,
      bodyText: input.bodyText,
      isRead: false,
      createdAt,
    };
  }

  listEmailsForRecipient(
    recipientEmail: string,
    filters: { eventType?: string; search?: string } = {},
  ): NotificationEmailRecord[] {
    const clauses: string[] = ['LOWER(recipient_email) = LOWER(?)'];
    const params: string[] = [recipientEmail.trim()];

    if (filters.eventType && filters.eventType !== 'ALL') {
      clauses.push('event_type = ?');
      params.push(filters.eventType);
    }
    if (filters.search && filters.search.trim()) {
      const q = `%${filters.search.trim().toLowerCase()}%`;
      clauses.push("(LOWER(subject) LIKE ? OR LOWER(COALESCE(order_number, '')) LIKE ?)");
      params.push(q, q);
    }

    const whereSql = `WHERE ${clauses.join(' AND ')}`;
    const rows = this.db.all<NotificationRow>(
      `SELECT * FROM notifications ${whereSql} ORDER BY created_at DESC LIMIT 150`,
      params,
    );
    return rows.map(mapNotification);
  }

  private registerRoutes(): void {
    // Strictly authenticated & scoped to the signed-in user's own email (applies to admins too)
    this.router.get('/messages', this.auth.requireAuth, (req: AuthenticatedRequest, res: Response) => {
      const eventType = typeof req.query.eventType === 'string' ? req.query.eventType : undefined;
      const search = typeof req.query.search === 'string' ? req.query.search : undefined;
      const messages = this.listEmailsForRecipient(req.user!.email, { eventType, search });
      const unreadCount = messages.filter((m) => !m.isRead).length;
      res.json({ messages, unreadCount });
    });

    this.router.patch(
      '/messages/:id/read',
      this.auth.requireAuth,
      (req: AuthenticatedRequest, res: Response) => {
        const id = String(req.params.id);
        const row = this.db.get<{ recipient_email: string }>(
          'SELECT recipient_email FROM notifications WHERE id = ?',
          [id],
        );
        if (!row) {
          res.status(404).json({ error: localizedError(req, 'Email message not found.', 'የኢሜይል መልዕክቱ አልተገኘም።') });
          return;
        }
        if (row.recipient_email.toLowerCase() !== req.user!.email.toLowerCase()) {
          res.status(403).json({
            error: localizedError(req, 'You cannot access another user’s email.', 'የሌላ ሰውን ኢሜይል ማየት አይችሉም።'),
          });
          return;
        }
        this.db.run(
          'UPDATE notifications SET is_read = 1 WHERE id = ? AND LOWER(recipient_email) = LOWER(?)',
          [id, req.user!.email],
        );
        res.json({ ok: true, id });
      },
    );

    this.router.post(
      '/messages/mark-all-read',
      this.auth.requireAuth,
      (req: AuthenticatedRequest, res: Response) => {
        this.db.run(
          'UPDATE notifications SET is_read = 1 WHERE LOWER(recipient_email) = LOWER(?)',
          [req.user!.email],
        );
        res.json({ ok: true });
      },
    );

    // Private internal endpoint for container-to-container email delivery
    this.router.post('/internal/send', requireInternalKey, (req, res: Response) => {
      const body = req.body as Partial<SendOrderEmailInput>;
      if (!body.orderId || !body.orderNumber || !body.recipientEmail || !body.subject || !body.bodyText) {
        res.status(400).json({
          error: localizedError(req, 'Missing required email fields.', 'አስፈላጊ የኢሜይል መረጃዎች ጎድለዋል።'),
        });
        return;
      }
      const created = this.sendOrderEmail({
        orderId: String(body.orderId),
        orderNumber: String(body.orderNumber),
        recipientEmail: String(body.recipientEmail),
        recipientName: String(body.recipientName || body.recipientEmail),
        eventType: (body.eventType || 'ORDER_CONFIRMED') as NotificationEmailRecord['eventType'],
        subject: String(body.subject),
        bodyText: String(body.bodyText),
      });
      res.status(201).json({ email: created });
    });
  }
}
