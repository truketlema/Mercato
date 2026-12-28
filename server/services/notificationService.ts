import { Router } from 'express';
import { SqliteStore } from '../db';
import { NotificationEmailRecord } from '../types';
import { IAuthService } from './authService';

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

export class NotificationService implements INotificationService {
  readonly router: Router;

  constructor(
    _db: SqliteStore,
    _auth: Pick<IAuthService, 'requireAuth' | 'requireAdmin'>,
  ) {
    this.router = Router();
    this.router.use((_req, res) => {
      res.status(501).json({ error: 'Notification component is not implemented yet.' });
    });
  }

  sendOrderEmail(input: SendOrderEmailInput): NotificationEmailRecord {
    return {
      id: 'stub',
      messageId: 'stub',
      orderId: input.orderId,
      orderNumber: input.orderNumber,
      recipientEmail: input.recipientEmail,
      recipientName: input.recipientName,
      senderEmail: 'noreply@mercato.local',
      subject: input.subject,
      eventType: input.eventType,
      bodyText: input.bodyText,
      isRead: false,
      createdAt: new Date().toISOString(),
    };
  }

  listEmailsForRecipient(): NotificationEmailRecord[] {
    return [];
  }
}
