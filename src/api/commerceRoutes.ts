import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { getUserWithProfile, verifyUserToken } from '../domain/auth.js';
import {
  addToCart,
  advanceOrderStage,
  cancelOrder,
  clearCart,
  getOrderById,
  getRestaurantMenu,
  getUsualRecommendations,
  listOrders,
  previewOrder,
  placeOrder,
  searchRestaurants,
  updateCartItemQuantity,
  viewCart,
} from '../domain/commerce.js';
import { AppError } from '../domain/errors.js';
import { getTimeAndWeatherSuggestion } from '../domain/weather.js';
import { type AuthenticatedRequest, requireAuth } from './middleware/auth.js';

function parseOptionalBool(val: unknown): boolean | undefined {
  if (val === undefined || val === null || val === '') return undefined;
  if (typeof val === 'boolean') return val;
  if (typeof val === 'string') {
    const low = val.trim().toLowerCase();
    if (low === 'true' || low === '1') return true;
    if (low === 'false' || low === '0') return false;
  }
  return undefined;
}

const searchQuerySchema = z.object({
  city: z.string().optional(),
  q: z.string().optional(),
  query: z.string().optional(),
  cuisine: z.string().optional(),
  veg: z.unknown().optional(),
  vegOnly: z.unknown().optional(),
  veg_only: z.unknown().optional(),
  maxPrice: z.coerce.number().int().positive().optional(),
  max_price: z.coerce.number().int().positive().optional(),
  priceBand: z.coerce.number().int().min(1).max(4).optional(),
  price_band: z.coerce.number().int().min(1).max(4).optional(),
  minRating: z.coerce.number().min(0).max(5).optional(),
  min_rating: z.coerce.number().min(0).max(5).optional(),
  maxEta: z.coerce.number().int().positive().optional(),
  max_eta: z.coerce.number().int().positive().optional(),
  maxEtaMinutes: z.coerce.number().int().positive().optional(),
  max_eta_minutes: z.coerce.number().int().positive().optional(),
  minSpice: z.coerce.number().int().min(0).max(5).optional(),
  min_spice: z.coerce.number().int().min(0).max(5).optional(),
  minSpiceLevel: z.coerce.number().int().min(0).max(5).optional(),
  maxSpice: z.coerce.number().int().min(0).max(5).optional(),
  max_spice: z.coerce.number().int().min(0).max(5).optional(),
  maxSpiceLevel: z.coerce.number().int().min(0).max(5).optional(),
  isOpen: z.unknown().optional(),
  is_open: z.unknown().optional(),
  includeClosed: z.unknown().optional(),
  include_closed: z.unknown().optional(),
  limit: z.coerce.number().int().min(1).max(120).optional(),
});

const menuQuerySchema = z.object({
  q: z.string().optional(),
  query: z.string().optional(),
  veg: z.unknown().optional(),
  vegOnly: z.unknown().optional(),
  veg_only: z.unknown().optional(),
  maxPrice: z.coerce.number().int().positive().optional(),
  max_price: z.coerce.number().int().positive().optional(),
  minSpice: z.coerce.number().int().min(0).max(5).optional(),
  min_spice: z.coerce.number().int().min(0).max(5).optional(),
  maxSpice: z.coerce.number().int().min(0).max(5).optional(),
  max_spice: z.coerce.number().int().min(0).max(5).optional(),
  includeUnsafe: z.unknown().optional(),
  include_unsafe: z.unknown().optional(),
});

const addToCartSchema = z.object({
  dishId: z.string().min(1).optional(),
  dish_id: z.string().min(1).optional(),
  quantity: z.number().int().min(0).max(50).optional().default(1),
  replaceCart: z.boolean().optional(),
  replace_cart: z.boolean().optional(),
});

const updateCartItemSchema = z.object({
  quantity: z.number().int().min(0).max(50),
});

const previewOrderSchema = z.object({
  deliveryAddress: z.string().max(300).optional(),
  delivery_address: z.string().max(300).optional(),
  budgetLimit: z.number().int().positive().optional(),
  budget_limit: z.number().int().positive().optional(),
});

const placeOrderSchema = z.object({
  confirmationId: z.string().uuid().optional(),
  confirmation_id: z.string().uuid().optional(),
  highValueConfirmed: z.boolean().optional(),
  high_value_confirmed: z.boolean().optional(),
});

const cancelOrderSchema = z.object({
  reason: z.string().max(300).optional(),
});

export function createCommerceRouter(): Router {
  const router = Router();

  router.get('/api/restaurants', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const q = searchQuerySchema.parse(req.query);
    const result = await searchRestaurants(req.userId!, {
      city: q.city,
      query: q.query ?? q.q,
      cuisine: q.cuisine,
      vegOnly: parseOptionalBool(q.vegOnly ?? q.veg_only ?? q.veg),
      maxPrice: q.maxPrice ?? q.max_price,
      priceBand: q.priceBand ?? q.price_band,
      minRating: q.minRating ?? q.min_rating,
      maxEtaMinutes: q.maxEtaMinutes ?? q.max_eta_minutes ?? q.maxEta ?? q.max_eta,
      minSpiceLevel: q.minSpiceLevel ?? q.minSpice ?? q.min_spice,
      maxSpiceLevel: q.maxSpiceLevel ?? q.maxSpice ?? q.max_spice,
      isOpen: parseOptionalBool(q.isOpen ?? q.is_open),
      includeClosed: parseOptionalBool(q.includeClosed ?? q.include_closed),
      limit: q.limit,
    });
    res.status(200).json(result);
  });

  router.get(
    '/api/restaurants/:id/menu',
    requireAuth,
    async (req: AuthenticatedRequest, res: Response) => {
      const q = menuQuerySchema.parse(req.query);
      const restaurantId = String(req.params.id);
      const result = await getRestaurantMenu(req.userId!, restaurantId, {
        query: q.query ?? q.q,
        vegOnly: parseOptionalBool(q.vegOnly ?? q.veg_only ?? q.veg),
        maxPrice: q.maxPrice ?? q.max_price,
        minSpiceLevel: q.minSpice ?? q.min_spice,
        maxSpiceLevel: q.maxSpice ?? q.max_spice,
        includeUnsafe: parseOptionalBool(q.includeUnsafe ?? q.include_unsafe),
      });
      res.status(200).json(result);
    },
  );

  router.get('/api/cart', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const cart = await viewCart(req.userId!);
    res.status(200).json(cart);
  });

  router.post('/api/cart/items', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const body = addToCartSchema.parse(req.body);
    const dishId = body.dishId ?? body.dish_id;
    if (!dishId) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'dishId (or dish_id) is required.',
        },
      });
      return;
    }
    const cart = await addToCart(req.userId!, {
      dishId,
      quantity: body.quantity,
      replaceCart: body.replaceCart ?? body.replace_cart ?? false,
    });
    res.status(200).json(cart);
  });

  router.patch(
    '/api/cart/items/:dishId',
    requireAuth,
    async (req: AuthenticatedRequest, res: Response) => {
      const body = updateCartItemSchema.parse(req.body);
      const cart = await updateCartItemQuantity(
        req.userId!,
        String(req.params.dishId),
        body.quantity,
      );
      res.status(200).json(cart);
    },
  );

  router.delete(
    '/api/cart/items/:dishId',
    requireAuth,
    async (req: AuthenticatedRequest, res: Response) => {
      const cart = await updateCartItemQuantity(req.userId!, String(req.params.dishId), 0);
      res.status(200).json(cart);
    },
  );

  router.delete('/api/cart', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const cart = await clearCart(req.userId!);
    res.status(200).json(cart);
  });

  router.post(
    '/api/orders/preview',
    requireAuth,
    async (req: AuthenticatedRequest, res: Response) => {
      const body = previewOrderSchema.parse(req.body ?? {});
      const preview = await previewOrder(req.userId!, {
        deliveryAddress: body.deliveryAddress ?? body.delivery_address,
        budgetLimit: body.budgetLimit ?? body.budget_limit,
      });
      res.status(200).json(preview);
    },
  );

  router.post('/api/orders', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const body = placeOrderSchema.parse(req.body);
    const confirmationId = body.confirmationId ?? body.confirmation_id;
    if (!confirmationId) {
      res.status(400).json({
        error: {
          code: 'CONFIRMATION_REQUIRED',
          message: 'confirmationId (or confirmation_id) from preview_order is required.',
        },
      });
      return;
    }
    const order = await placeOrder(req.userId!, {
      confirmationId,
      highValueConfirmed: body.highValueConfirmed ?? body.high_value_confirmed,
    });
    res.status(201).json(order);
  });

  router.get('/api/orders', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const orders = await listOrders(req.userId!);
    res.status(200).json({ orders });
  });

  router.get('/api/orders/:id', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const order = await getOrderById(req.userId!, String(req.params.id));
    res.status(200).json(order);
  });

  router.post(
    '/api/orders/:id/cancel',
    requireAuth,
    async (req: AuthenticatedRequest, res: Response) => {
      const body = cancelOrderSchema.parse(req.body ?? {});
      const order = await cancelOrder(req.userId!, String(req.params.id), body.reason);
      res.status(200).json(order);
    },
  );

  router.post(
    '/api/orders/:id/advance',
    requireAuth,
    async (req: AuthenticatedRequest, res: Response) => {
      const order = await advanceOrderStage(req.userId!, String(req.params.id));
      res.status(200).json(order);
    },
  );

  router.get('/api/orders/:id/stream', async (req: Request, res: Response) => {
    const authHeader = req.headers.authorization;
    const queryToken = typeof req.query.token === 'string' ? req.query.token : '';
    const token =
      authHeader && authHeader.startsWith('Bearer ')
        ? authHeader.slice('Bearer '.length).trim()
        : queryToken.trim();

    if (!token) {
      throw new AppError(401, 'UNAUTHORIZED', 'Missing authentication token for order stream.');
    }
    const { userId } = await verifyUserToken(token);
    const orderId = String(req.params.id);

    // Verify order exists & belongs to user before starting SSE headers
    let latestOrder = await getOrderById(userId, orderId);

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    let closed = false;
    req.on('close', () => {
      closed = true;
    });

    const writeStatus = (order: typeof latestOrder) => {
      if (closed) return;
      res.write(`event: status\ndata: ${JSON.stringify(order)}\n\n`);
    };

    writeStatus(latestOrder);

    if (latestOrder.status === 'DELIVERED' || latestOrder.status === 'CANCELLED') {
      res.end();
      return;
    }

    let lastSig = `${latestOrder.status}:${latestOrder.events.length}`;
    let ticks = 0;

    const timer = setInterval(async () => {
      if (closed) {
        clearInterval(timer);
        return;
      }
      try {
        ticks += 1;
        const current = await getOrderById(userId, orderId);
        const sig = `${current.status}:${current.events.length}`;
        if (sig !== lastSig) {
          lastSig = sig;
          writeStatus(current);
        } else if (ticks % 5 === 0) {
          res.write(`: keep-alive\n\n`);
        }
        if (current.status === 'DELIVERED' || current.status === 'CANCELLED') {
          clearInterval(timer);
          if (!closed) res.end();
        }
      } catch {
        clearInterval(timer);
        if (!closed) res.end();
      }
    }, 2000);
  });

  router.get(
    '/api/recommendations',
    requireAuth,
    async (req: AuthenticatedRequest, res: Response) => {
      const [{ profile }, usualData] = await Promise.all([
        getUserWithProfile(req.userId!),
        getUsualRecommendations(req.userId!),
      ]);
      const weather = await getTimeAndWeatherSuggestion({
        city: profile.city,
        lat: profile.lat,
        lng: profile.lng,
        budget: profile.default_budget,
      });
      res.status(200).json({
        ...usualData,
        weather,
      });
    },
  );

  return router;
}
