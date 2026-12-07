import { z } from 'zod';

export const managedAccountInputSchema = z.object({
  platformType: z.string().trim().min(1, 'Platform is required').max(50),
  email: z.string().trim().min(1, 'Email / username is required').max(255),
  password: z.string().min(1, 'Password is required').max(255),
  balance: z.string().trim().max(100).nullable().optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
});

export type ManagedAccountInput = z.infer<typeof managedAccountInputSchema>;

export interface ManagedAccountDto {
  id: string;
  platformType: string;
  email: string;
  password: string;
  balance: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
}
