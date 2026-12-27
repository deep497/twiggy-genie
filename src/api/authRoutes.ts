import { Router, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import {
  createEvalUserAndToken,
  getUserWithProfile,
  loginUser,
  signupUser,
  updateUserProfile,
} from '../domain/auth.js';
import { DIETS } from '../domain/safety.js';
import { type AuthenticatedRequest, requireAuth } from './middleware/auth.js';

const signupSchema = z.object({
  email: z.string().email(),
  password: z.string().min(6).max(128),
  name: z.string().min(1).max(100),
  city: z.string().min(1),
  address: z.string().max(300).optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  diet: z.enum(DIETS).optional().default('veg'),
  allergens: z.array(z.string()).optional().default([]),
  defaultBudget: z.number().int().positive().max(100000).optional(),
  default_budget: z.number().int().positive().max(100000).optional(),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

const updateProfileSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  city: z.string().min(1).optional(),
  address: z.string().max(300).optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  diet: z.enum(DIETS).optional(),
  allergens: z.array(z.string()).optional(),
  defaultBudget: z.number().int().positive().max(100000).optional(),
  default_budget: z.number().int().positive().max(100000).optional(),
});

const evalTokenSchema = z.object({
  diet: z.enum(DIETS),
  allergens: z.array(z.string()).optional().default([]),
  city: z.string().min(1),
  budget: z.number().int().positive().max(100000).optional().default(500),
});

export interface AuthRouterOptions {
  evalRateLimitMax?: number;
}

export function createAuthRouter(options: AuthRouterOptions = {}): Router {
  const router = Router();

  const evalLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: options.evalRateLimitMax ?? Number(process.env.EVAL_RATE_LIMIT_MAX || 300),
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: {
      error: {
        code: 'RATE_LIMITED',
        message: 'Too many eval token requests. Please try again shortly.',
      },
    },
  });

  router.post('/api/auth/signup', async (req: Request, res: Response) => {
    const body = signupSchema.parse(req.body);
    const session = await signupUser({
      email: body.email,
      password: body.password,
      name: body.name,
      city: body.city,
      address: body.address,
      lat: body.lat,
      lng: body.lng,
      diet: body.diet,
      allergens: body.allergens,
      defaultBudget: body.defaultBudget ?? body.default_budget,
    });
    res.status(201).json(session);
  });

  router.post('/api/auth/login', async (req: Request, res: Response) => {
    const body = loginSchema.parse(req.body);
    const session = await loginUser(body.email, body.password);
    res.status(200).json(session);
  });

  router.get('/api/profile', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const result = await getUserWithProfile(req.userId!);
    res.status(200).json(result);
  });

  const handleProfileUpdate = async (req: AuthenticatedRequest, res: Response) => {
    const body = updateProfileSchema.parse(req.body);
    const result = await updateUserProfile(req.userId!, {
      name: body.name,
      city: body.city,
      address: body.address,
      lat: body.lat,
      lng: body.lng,
      diet: body.diet,
      allergens: body.allergens,
      defaultBudget: body.defaultBudget ?? body.default_budget,
    });
    res.status(200).json(result);
  };

  router.put('/api/profile', requireAuth, handleProfileUpdate);
  router.patch('/api/profile', requireAuth, handleProfileUpdate);

  router.post('/api/eval/token', evalLimiter, async (req: Request, res: Response) => {
    const body = evalTokenSchema.parse(req.body);
    const result = await createEvalUserAndToken({
      diet: body.diet,
      allergens: body.allergens,
      city: body.city,
      budget: body.budget,
    });
    res.status(200).json(result);
  });

  return router;
}
