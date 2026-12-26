import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { verifyUserToken } from '../domain/auth.js';
import {
  addGroupOrderItem,
  createGroupOrder,
  getGroupMenuForParticipant,
  getGroupOrder,
  placeGroupOrder,
  previewGroupOrder,
  removeGroupOrderItem,
} from '../domain/groupOrder.js';
import { DIETS } from '../domain/safety.js';
import { type AuthenticatedRequest, requireAuth } from './middleware/auth.js';

const createGroupSchema = z.object({
  restaurantId: z.string().min(1).optional(),
  restaurant_id: z.string().min(1).optional(),
});

const addGroupItemSchema = z.object({
  participantName: z.string().min(1).max(80),
  diet: z.enum(DIETS),
  allergens: z.array(z.string()).optional().default([]),
  dishId: z.string().min(1),
  quantity: z.number().int().min(1).max(50).optional().default(1),
});

const previewGroupSchema = z.object({
  deliveryAddress: z.string().max(300).optional(),
});

const placeGroupSchema = z.object({
  confirmationId: z.string().uuid(),
  highValueConfirmed: z.boolean().optional(),
});

async function tryOptionalAuth(req: Request): Promise<string | undefined> {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return undefined;
  try {
    const { userId } = await verifyUserToken(header.slice('Bearer '.length).trim());
    return userId;
  } catch {
    return undefined;
  }
}

export function createGroupRouter(): Router {
  const router = Router();

  router.post(
    '/api/group-orders',
    requireAuth,
    async (req: AuthenticatedRequest, res: Response) => {
      const body = createGroupSchema.parse(req.body);
      const restaurantId = body.restaurantId ?? body.restaurant_id;
      if (!restaurantId) {
        res.status(400).json({
          error: { code: 'VALIDATION_ERROR', message: 'restaurantId is required.' },
        });
        return;
      }
      const group = await createGroupOrder(req.userId!, restaurantId);
      res.status(201).json(group);
    },
  );

  router.get('/api/group-orders/:shareCode', async (req: Request, res: Response) => {
    const viewerId = await tryOptionalAuth(req);
    const group = await getGroupOrder(String(req.params.shareCode), viewerId);
    res.status(200).json(group);
  });

  router.get('/api/group-orders/:shareCode/menu', async (req: Request, res: Response) => {
    const dietRaw = typeof req.query.diet === 'string' ? req.query.diet : 'veg';
    const diet = (DIETS as readonly string[]).includes(dietRaw)
      ? (dietRaw as (typeof DIETS)[number])
      : 'veg';
    const allergensRaw =
      typeof req.query.allergens === 'string' && req.query.allergens.trim()
        ? req.query.allergens.split(',').map((s) => s.trim())
        : [];
    const menu = await getGroupMenuForParticipant(
      String(req.params.shareCode),
      diet,
      allergensRaw,
    );
    res.status(200).json(menu);
  });

  router.post('/api/group-orders/:shareCode/items', async (req: Request, res: Response) => {
    const viewerId = await tryOptionalAuth(req);
    const body = addGroupItemSchema.parse(req.body);
    const group = await addGroupOrderItem(
      String(req.params.shareCode),
      {
        participantName: body.participantName,
        diet: body.diet,
        allergens: body.allergens,
        dishId: body.dishId,
        quantity: body.quantity,
      },
      viewerId,
    );
    res.status(200).json(group);
  });

  router.delete(
    '/api/group-orders/:shareCode/items/:itemId',
    async (req: Request, res: Response) => {
      const viewerId = await tryOptionalAuth(req);
      const group = await removeGroupOrderItem(
        String(req.params.shareCode),
        String(req.params.itemId),
        viewerId,
      );
      res.status(200).json(group);
    },
  );

  router.post(
    '/api/group-orders/:shareCode/preview',
    requireAuth,
    async (req: AuthenticatedRequest, res: Response) => {
      const body = previewGroupSchema.parse(req.body ?? {});
      const preview = await previewGroupOrder(req.userId!, String(req.params.shareCode), {
        deliveryAddress: body.deliveryAddress,
      });
      res.status(200).json(preview);
    },
  );

  router.post(
    '/api/group-orders/:shareCode/place',
    requireAuth,
    async (req: AuthenticatedRequest, res: Response) => {
      const body = placeGroupSchema.parse(req.body);
      const order = await placeGroupOrder(req.userId!, String(req.params.shareCode), {
        confirmationId: body.confirmationId,
        highValueConfirmed: body.highValueConfirmed,
      });
      res.status(201).json(order);
    },
  );

  return router;
}
