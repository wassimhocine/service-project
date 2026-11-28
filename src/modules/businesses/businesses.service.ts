import type { BusinessWorkingHours, Prisma } from "@prisma/client";
import { AppError } from "../../errors/index.js";
import { prisma } from "../../infrastructure/prisma.js";
import {
  findBusinessOrThrow,
  verifyManagementAccess,
  verifyMemberAccess,
} from "../../utils/tenant-access.js";
import type {
  AddMemberInput,
  CreateBusinessInput,
  ListPublicBusinessesQueryInput,
  UpdateBusinessInput,
  UpdateMemberInput,
} from "./businesses.schemas.js";

const DEFAULT_WEEK = [0, 1, 2, 3, 4, 5, 6];
const DAY_NAMES = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

const publicBusinessSelect = {
  id: true,
  name: true,
  slug: true,
  description: true,
  email: true,
  phone: true,
  address: true,
  logoUrl: true,
  coverUrl: true,
  timezone: true,
  currency: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.BusinessSelect;

function formatTime(value: Date | null): string | null {
  return value ? value.toISOString().slice(11, 16) : null;
}

function normalizeWorkingHours(rows: BusinessWorkingHours[]) {
  return DEFAULT_WEEK.map((dayOfWeek) => {
    const row = rows.find((entry) => entry.dayOfWeek === dayOfWeek);
    const isClosed = !row || row.isClosed || !row.startTime || !row.endTime;

    return {
      dayOfWeek,
      day: DAY_NAMES[dayOfWeek],
      startTime: isClosed ? null : formatTime(row.startTime),
      endTime: isClosed ? null : formatTime(row.endTime),
      isClosed,
    };
  });
}

function generateSlug(name: string): string {
  const base = name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return base || `biz-${Date.now()}`;
}

export async function createBusiness(userId: string, input: CreateBusinessInput) {
  const slug = input.slug ? input.slug.toLowerCase().trim() : generateSlug(input.name);

  const existingSlug = await prisma.business.findUnique({
    where: { slug },
  });

  if (existingSlug) {
    throw new AppError("Business slug is already taken", 409, "CONFLICT");
  }

  // Atomically create the business and assign the creator as the initial OWNER
  const result = await prisma.$transaction(async (tx) => {
    const business = await tx.business.create({
      data: {
        name: input.name,
        slug,
        description: input.description,
        email: input.email.toLowerCase(),
        phone: input.phone,
        address: input.address,
        logoUrl: input.logoUrl ?? null,
        coverUrl: input.coverUrl ?? null,
        timezone: input.timezone ?? "UTC",
        currency: input.currency ?? "USD",
        status: "ACTIVE",
      },
    });

    const membership = await tx.businessMembership.create({
      data: {
        userId,
        businessId: business.id,
        role: "OWNER",
        status: "ACTIVE",
      },
    });

    return { business, membership };
  });

  return {
    ...result.business,
    myRole: result.membership.role,
  };
}

export async function getBusiness(userId: string, businessId: string) {
  const business = await findBusinessOrThrow(businessId);
  const membership = await verifyMemberAccess(userId, businessId);

  return {
    ...business,
    myRole: membership.role,
  };
}

export async function listUserBusinesses(userId: string) {
  const memberships = await prisma.businessMembership.findMany({
    where: {
      userId,
      status: "ACTIVE",
    },
    include: {
      business: true,
    },
    orderBy: {
      createdAt: "desc",
    },
  });

  return memberships.map((m) => ({
    ...m.business,
    myRole: m.role,
  }));
}

export async function updateBusiness(userId: string, businessId: string, input: UpdateBusinessInput) {
  const business = await prisma.business.findUnique({
    where: { id: businessId },
  });

  if (!business) {
    throw new AppError("Business not found", 404, "NOT_FOUND");
  }

  const membership = await prisma.businessMembership.findUnique({
    where: {
      userId_businessId: { userId, businessId },
    },
  });

  if (!membership || membership.status !== "ACTIVE" || membership.role !== "OWNER") {
    throw new AppError("Only business owners can update business settings", 403, "FORBIDDEN");
  }

  if (input.slug) {
    const existing = await prisma.business.findFirst({
      where: {
        slug: input.slug.toLowerCase(),
        NOT: { id: businessId },
      },
    });

    if (existing) {
      throw new AppError("Business slug is already taken", 409, "CONFLICT");
    }
  }

  return prisma.business.update({
    where: { id: businessId },
    data: {
      ...(input.name !== undefined && { name: input.name }),
      ...(input.slug !== undefined && { slug: input.slug.toLowerCase() }),
      ...(input.description !== undefined && { description: input.description }),
      ...(input.email !== undefined && { email: input.email.toLowerCase() }),
      ...(input.phone !== undefined && { phone: input.phone }),
      ...(input.address !== undefined && { address: input.address }),
      ...(input.logoUrl !== undefined && { logoUrl: input.logoUrl }),
      ...(input.coverUrl !== undefined && { coverUrl: input.coverUrl }),
      ...(input.timezone !== undefined && { timezone: input.timezone }),
      ...(input.currency !== undefined && { currency: input.currency }),
      ...(input.status !== undefined && { status: input.status }),
    },
  });
}

export async function listMembers(userId: string, businessId: string) {
  await verifyMemberAccess(userId, businessId);

  return prisma.businessMembership.findMany({
    where: { businessId },
    include: {
      user: {
        select: {
          id: true,
          email: true,
          firstName: true,
          lastName: true,
          phone: true,
          status: true,
        },
      },
    },
    orderBy: {
      createdAt: "asc",
    },
  });
}

export async function addMember(userId: string, businessId: string, input: AddMemberInput) {
  const caller = await verifyManagementAccess(
    userId,
    businessId,
    "Only owners and managers can add members"
  );

  if (caller.role === "MANAGER" && input.role === "OWNER") {
    throw new AppError("Managers cannot assign the OWNER role", 403, "FORBIDDEN");
  }

  const targetUser = await prisma.user.findUnique({
    where: { email: input.email.toLowerCase() },
  });

  if (!targetUser) {
    throw new AppError("No user found with the provided email", 404, "NOT_FOUND");
  }

  const existingMember = await prisma.businessMembership.findUnique({
    where: {
      userId_businessId: {
        userId: targetUser.id,
        businessId,
      },
    },
  });

  if (existingMember) {
    throw new AppError("User is already a member of this business", 409, "CONFLICT");
  }

  return prisma.businessMembership.create({
    data: {
      userId: targetUser.id,
      businessId,
      role: input.role,
      status: input.status,
    },
    include: {
      user: {
        select: {
          id: true,
          email: true,
          firstName: true,
          lastName: true,
          phone: true,
        },
      },
    },
  });
}

export async function updateMember(
  userId: string,
  businessId: string,
  memberId: string,
  input: UpdateMemberInput
) {
  const caller = await verifyManagementAccess(
    userId,
    businessId,
    "Only owners and managers can update members"
  );

  const target = await prisma.businessMembership.findUnique({
    where: { id: memberId },
  });

  if (!target || target.businessId !== businessId) {
    throw new AppError("Membership not found in this business", 404, "NOT_FOUND");
  }

  if (caller.role === "MANAGER") {
    if (target.role === "OWNER") {
      throw new AppError("Managers cannot modify an OWNER membership", 403, "FORBIDDEN");
    }
    if (input.role === "OWNER") {
      throw new AppError("Managers cannot promote members to OWNER", 403, "FORBIDDEN");
    }
  }

  // Prevent demoting or suspending the last active owner of the business
  const isDemotingOrSuspendingOwner =
    target.role === "OWNER" &&
    ((input.role && input.role !== "OWNER") || (input.status && input.status !== "ACTIVE"));

  if (isDemotingOrSuspendingOwner) {
    const activeOwnerCount = await prisma.businessMembership.count({
      where: {
        businessId,
        role: "OWNER",
        status: "ACTIVE",
      },
    });

    if (activeOwnerCount <= 1) {
      throw new AppError("Cannot demote or suspend the last active owner of the business", 409, "CONFLICT");
    }
  }

  return prisma.businessMembership.update({
    where: { id: memberId },
    data: {
      ...(input.role !== undefined && { role: input.role }),
      ...(input.status !== undefined && { status: input.status }),
    },
    include: {
      user: {
        select: {
          id: true,
          email: true,
          firstName: true,
          lastName: true,
          phone: true,
        },
      },
    },
  });
}

// Public read-only directory: only ACTIVE businesses and non-sensitive fields
// are exposed (never memberships, customers, or suspended tenants).
export async function listPublicBusinesses(query: ListPublicBusinessesQueryInput) {
  const where: Prisma.BusinessWhereInput = { status: "ACTIVE" };

  if (query.search) {
    const s = query.search;
    where.OR = [
      { name: { contains: s, mode: "insensitive" } },
      { description: { contains: s, mode: "insensitive" } },
      { address: { contains: s, mode: "insensitive" } },
    ];
  }

  const skip = (query.page - 1) * query.limit;

  const [total, data] = await Promise.all([
    prisma.business.count({ where }),
    prisma.business.findMany({
      where,
      select: publicBusinessSelect,
      skip,
      take: query.limit,
      orderBy: { createdAt: "desc" },
    }),
  ]);

  return {
    data,
    pagination: {
      total,
      page: query.page,
      limit: query.limit,
      totalPages: Math.ceil(total / query.limit),
    },
  };
}

// Public browsing page by slug: returns only ACTIVE businesses, active
// services, normalized 7-day hours, and public staff display info (no emails/phones).
export async function getPublicBusinessBySlug(slug: string) {
  const business = await prisma.business.findUnique({
    where: { slug: slug.toLowerCase() },
    select: {
      ...publicBusinessSelect,
      status: true,
      services: {
        where: { status: "ACTIVE" },
        select: {
          id: true,
          name: true,
          description: true,
          durationMinutes: true,
          price: true,
        },
        orderBy: { name: "asc" },
      },
      workingHours: {
        orderBy: { dayOfWeek: "asc" },
      },
      memberships: {
        where: { role: "STAFF", status: "ACTIVE" },
        select: {
          id: true,
          user: {
            select: {
              firstName: true,
              lastName: true,
            },
          },
          staffServices: {
            select: {
              serviceId: true,
            },
          },
        },
        orderBy: { createdAt: "asc" },
      },
    },
  });

  if (!business || business.status !== "ACTIVE") {
    throw new AppError("Business not found", 404, "NOT_FOUND");
  }

  const { status: _status, workingHours, memberships, ...publicInfo } = business;

  return {
    ...publicInfo,
    workingHours: normalizeWorkingHours(workingHours),
    staff: memberships.map((member) => ({
      id: member.id,
      firstName: member.user.firstName,
      lastName: member.user.lastName,
      serviceIds: member.staffServices.map((entry) => entry.serviceId),
    })),
  };
}
