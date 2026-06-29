import Fastify, { FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import websocket from '@fastify/websocket';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import mercurius from 'mercurius';
import { schema } from './graphql/schema';
import { resolvers } from './graphql/resolvers';

export function buildApp(): FastifyInstance {
  const app = Fastify({
    logger: true,
  });

  // Register CORS
  app.register(cors, {
    origin: '*',
  });

  // Register WebSockets (required for GraphQL Subscriptions)
  app.register(websocket);

  // Register Swagger (OpenAPI Spec Generator)
  app.register(swagger, {
    openapi: {
      info: {
        title: 'Private Peer-Reviewed DSA Platform API',
        description: 'REST API documentation for the Private Peer-Reviewed DSA Platform. GraphQL endpoints can be explored via GraphiQL at /graphiql.',
        version: '0.1.0',
      },
      servers: [
        {
          url: 'http://localhost:3000',
          description: 'Development server',
        },
      ],
      tags: [
        { name: 'System', description: 'System status and meta-endpoints' },
        { name: 'Sharing', description: 'Public achievement and snapshot routes' },
      ],
    },
  });

  // Register Swagger UI (Interactive API Panel)
  app.register(swaggerUi, {
    routePrefix: '/documentation',
    uiConfig: {
      docExpansion: 'list',
      deepLinking: false,
    },
  });

  // Register Mercurius GraphQL
  app.register(mercurius, {
    schema,
    resolvers,
    subscription: true,
    graphiql: true, // GraphiQL Playground at /graphiql
  });

  // Welcome Route
  app.get(
    '/',
    {
      schema: {
        description: 'Welcome endpoint returning API status and endpoints metadata.',
        tags: ['System'],
        response: {
          200: {
            description: 'Success response',
            type: 'object',
            properties: {
              message: { type: 'string' },
              status: { type: 'string' },
              timestamp: { type: 'string' },
              endpoints: {
                type: 'object',
                properties: {
                  graphql: { type: 'string' },
                  graphiql: { type: 'string' },
                  documentation: { type: 'string' },
                },
              },
            },
          },
        },
      },
    },
    async () => {
      return {
        message: 'Welcome to the Private Peer-Reviewed DSA Platform API!',
        status: 'active',
        timestamp: new Date().toISOString(),
        endpoints: {
          graphql: '/graphql',
          graphiql: '/graphiql',
          documentation: '/documentation',
        },
      };
    },
  );

  return app;
}
