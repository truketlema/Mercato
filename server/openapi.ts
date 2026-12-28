export function buildOpenApiSpec() {
  return {
    openapi: '3.1.0',
    info: {
      title: 'Mercato Component-Based E-Commerce API',
      version: '0.1.0',
      description:
        'Initial OpenAPI 3.1 baseline. Component owners extend this contract in their feature pull requests.',
    },
    servers: [{ url: '/api', description: 'Nginx Gateway / Composition Root' }],
    paths: {
      '/health': {
        get: {
          summary: 'Composition root health check',
          responses: {
            '200': { description: 'Service is reachable' },
          },
        },
      },
    },
  };
}
