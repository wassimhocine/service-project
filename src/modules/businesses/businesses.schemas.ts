import { z } from "zod";

function isValidTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

const ianaTimezone = z
  .string()
  .trim()
  .max(64)
  .refine(isValidTimeZone, "Invalid IANA timezone");

const httpUrl = z
  .string()
  .trim()
  .url("Must be a valid URL")
  .max(2048, "URL is too long")
  .refine((value) => /^https?:\/\//i.test(value), "URL must use http or https");

export const createBusinessSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(200),
  slug: z
    .string()
    .trim()
    .min(2, "Slug must be at least 2 characters")
    .max(120)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Slug can only contain lowercase alphanumeric characters and hyphens")
    .optional(),
  description: z.string().trim().optional(),
  email: z.string().trim().email("Invalid email address").max(320),
  phone: z.string().trim().min(1, "Phone number is required").max(30),
  address: z.string().trim().optional(),
  logoUrl: httpUrl.nullable().optional(),
  coverUrl: httpUrl.nullable().optional(),
  timezone: ianaTimezone.optional(),
  currency: z.string().trim().length(3, "Currency must be 3 characters").optional(),
});

export type CreateBusinessInput = z.infer<typeof createBusinessSchema>;

export const updateBusinessSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  slug: z
    .string()
    .trim()
    .min(2)
    .max(120)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Slug can only contain lowercase alphanumeric characters and hyphens")
    .optional(),
  description: z.string().trim().nullable().optional(),
  email: z.string().trim().email().max(320).optional(),
  phone: z.string().trim().min(1).max(30).optional(),
  address: z.string().trim().nullable().optional(),
  logoUrl: httpUrl.nullable().optional(),
  coverUrl: httpUrl.nullable().optional(),
  timezone: ianaTimezone.optional(),
  currency: z.string().trim().length(3).optional(),
  status: z.enum(["ACTIVE", "SUSPENDED"]).optional(),
});

export type UpdateBusinessInput = z.infer<typeof updateBusinessSchema>;

export const listPublicBusinessesQuerySchema = z.object({
  search: z.string().trim().optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export type ListPublicBusinessesQueryInput = z.infer<typeof listPublicBusinessesQuerySchema>;

export const addMemberSchema = z.object({
  email: z.string().trim().email("Invalid email address"),
  role: z.enum(["OWNER", "MANAGER", "STAFF"]).default("STAFF"),
  status: z.enum(["INVITED", "ACTIVE", "SUSPENDED"]).default("INVITED"),
});

export type AddMemberInput = z.infer<typeof addMemberSchema>;

export const updateMemberSchema = z
  .object({
    role: z.enum(["OWNER", "MANAGER", "STAFF"]).optional(),
    status: z.enum(["INVITED", "ACTIVE", "SUSPENDED"]).optional(),
  })
  .refine((data) => data.role !== undefined || data.status !== undefined, {
    message: "At least one of role or status must be provided",
  });

export type UpdateMemberInput = z.infer<typeof updateMemberSchema>;
