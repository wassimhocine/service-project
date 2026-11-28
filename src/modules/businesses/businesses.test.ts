import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { app } from "../../app.js";
import { prisma } from "../../infrastructure/prisma.js";

describe("Businesses Module", () => {
  const ownerEmail = "owner.biz.test@example.com";
  const managerEmail = "manager.biz.test@example.com";
  const staffEmail = "staff.biz.test@example.com";
  const outsiderEmail = "outsider.biz.test@example.com";
  const password = "Password123!";

  let ownerToken: string;
  let outsiderToken: string;

  const cleanDatabase = async () => {
    // Delete test memberships and businesses
    const testUsers = await prisma.user.findMany({
      where: {
        email: { in: [ownerEmail, managerEmail, staffEmail, outsiderEmail] },
      },
      select: { id: true },
    });
    const userIds = testUsers.map((u) => u.id);

    const testBusinesses = await prisma.business.findMany({
      where: { email: { contains: "biz.test" } },
      select: { id: true },
    });
    const businessIds = testBusinesses.map((b) => b.id);

    if (businessIds.length > 0) {
      await prisma.staffService.deleteMany({
        where: { service: { businessId: { in: businessIds } } },
      });
      await prisma.service.deleteMany({
        where: { businessId: { in: businessIds } },
      });
      await prisma.businessWorkingHours.deleteMany({
        where: { businessId: { in: businessIds } },
      });
      await prisma.businessMembership.deleteMany({
        where: { businessId: { in: businessIds } },
      });
      await prisma.business.deleteMany({
        where: { id: { in: businessIds } },
      });
    }

    if (userIds.length > 0) {
      await prisma.businessMembership.deleteMany({
        where: { userId: { in: userIds } },
      });
      await prisma.user.deleteMany({
        where: { id: { in: userIds } },
      });
    }
  };

  const registerUser = async (email: string, firstName: string, lastName: string) => {
    const res = await request(app).post("/api/v1/auth/register").send({
      email,
      password,
      firstName,
      lastName,
    });
    return res.body.token;
  };

  beforeAll(async () => {
    await cleanDatabase();
  });

  beforeEach(async () => {
    await cleanDatabase();
    ownerToken = await registerUser(ownerEmail, "Owner", "User");
    await registerUser(managerEmail, "Manager", "User");
    await registerUser(staffEmail, "Staff", "User");
    outsiderToken = await registerUser(outsiderEmail, "Outsider", "User");
  });

  afterAll(async () => {
    await cleanDatabase();
  });

  describe("POST /api/v1/businesses", () => {
    it("returns 401 when unauthenticated", async () => {
      const response = await request(app).post("/api/v1/businesses").send({
        name: "Barber Pro",
        email: "contact@biz.test",
        phone: "+123456789",
      });
      expect(response.status).toBe(401);
    });

    it("returns 400 when required fields are missing", async () => {
      const response = await request(app)
        .post("/api/v1/businesses")
        .set("Authorization", `Bearer ${ownerToken}`)
        .send({
          // missing name, email, phone
          description: "A beauty salon",
        });
      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe("VALIDATION_ERROR");
    });

    it("creates business and assigns creator as OWNER in a transaction", async () => {
      const response = await request(app)
        .post("/api/v1/businesses")
        .set("Authorization", `Bearer ${ownerToken}`)
        .send({
          name: "Barber King",
          slug: "barber-king",
          description: "Top barbershop in town",
          email: "contact@biz.test",
          phone: "+1234567890",
          address: "123 Main St",
          timezone: "America/New_York",
          currency: "USD",
        });

      expect(response.status).toBe(201);
      expect(response.body).toHaveProperty("id");
      expect(response.body.name).toBe("Barber King");
      expect(response.body.slug).toBe("barber-king");
      expect(response.body.status).toBe("ACTIVE");
      expect(response.body.myRole).toBe("OWNER");

      // Verify BusinessMembership was created in DB with OWNER role and ACTIVE status
      const membership = await prisma.businessMembership.findFirst({
        where: { businessId: response.body.id },
      });
      expect(membership).toBeDefined();
      expect(membership?.role).toBe("OWNER");
      expect(membership?.status).toBe("ACTIVE");
    });

    it("returns 409 CONFLICT if slug already exists", async () => {
      await request(app)
        .post("/api/v1/businesses")
        .set("Authorization", `Bearer ${ownerToken}`)
        .send({
          name: "Barber King",
          slug: "barber-king",
          email: "contact@biz.test",
          phone: "+1234567890",
        });

      const duplicate = await request(app)
        .post("/api/v1/businesses")
        .set("Authorization", `Bearer ${ownerToken}`)
        .send({
          name: "Another Barber King",
          slug: "barber-king",
          email: "contact2@biz.test",
          phone: "+1987654321",
        });

      expect(duplicate.status).toBe(409);
      expect(duplicate.body.error.code).toBe("CONFLICT");
    });

    it("returns 400 VALIDATION_ERROR when timezone is not a valid IANA timezone", async () => {
      const response = await request(app)
        .post("/api/v1/businesses")
        .set("Authorization", `Bearer ${ownerToken}`)
        .send({
          name: "Bad TZ Biz",
          slug: "bad-tz-biz",
          email: "tz@biz.test",
          phone: "+1234567890",
          timezone: "Not/A_Timezone",
        });

      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe("VALIDATION_ERROR");
    });
  });

  describe("GET /api/v1/businesses/:id", () => {
    let businessId: string;

    beforeEach(async () => {
      const res = await request(app)
        .post("/api/v1/businesses")
        .set("Authorization", `Bearer ${ownerToken}`)
        .send({
          name: "Test Spa",
          slug: "test-spa",
          email: "spa@biz.test",
          phone: "+111222333",
        });
      businessId = res.body.id;
    });

    it("returns business details when requester is an active member", async () => {
      const response = await request(app)
        .get(`/api/v1/businesses/${businessId}`)
        .set("Authorization", `Bearer ${ownerToken}`);

      expect(response.status).toBe(200);
      expect(response.body.id).toBe(businessId);
      expect(response.body.name).toBe("Test Spa");
      expect(response.body.myRole).toBe("OWNER");
    });

    it("returns 403 FORBIDDEN when user has no membership in this business", async () => {
      const response = await request(app)
        .get(`/api/v1/businesses/${businessId}`)
        .set("Authorization", `Bearer ${outsiderToken}`);

      expect(response.status).toBe(403);
      expect(response.body.error.code).toBe("FORBIDDEN");
    });

    it("returns 404 when business does not exist", async () => {
      const fakeUuid = "123e4567-e89b-12d3-a456-426614174000";
      const response = await request(app)
        .get(`/api/v1/businesses/${fakeUuid}`)
        .set("Authorization", `Bearer ${ownerToken}`);

      expect(response.status).toBe(404);
      expect(response.body.error.code).toBe("NOT_FOUND");
    });

    it("returns 400 VALIDATION_ERROR when business id is not a valid UUID", async () => {
      const response = await request(app)
        .get("/api/v1/businesses/not-a-uuid")
        .set("Authorization", `Bearer ${ownerToken}`);

      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe("VALIDATION_ERROR");
    });
  });

  describe("PATCH /api/v1/businesses/:id", () => {
    let businessId: string;

    beforeEach(async () => {
      const res = await request(app)
        .post("/api/v1/businesses")
        .set("Authorization", `Bearer ${ownerToken}`)
        .send({
          name: "Original Name",
          slug: "original-name",
          email: "original@biz.test",
          phone: "+111222333",
        });
      businessId = res.body.id;
    });

    it("updates business successfully when caller is OWNER", async () => {
      const response = await request(app)
        .patch(`/api/v1/businesses/${businessId}`)
        .set("Authorization", `Bearer ${ownerToken}`)
        .send({
          name: "Updated Name",
          description: "New updated description",
        });

      expect(response.status).toBe(200);
      expect(response.body.name).toBe("Updated Name");
      expect(response.body.description).toBe("New updated description");
    });

    it("returns 403 when non-owner tries to update business", async () => {
      const response = await request(app)
        .patch(`/api/v1/businesses/${businessId}`)
        .set("Authorization", `Bearer ${outsiderToken}`)
        .send({
          name: "Hacked Name",
        });

      expect(response.status).toBe(403);
      expect(response.body.error.code).toBe("FORBIDDEN");
    });
  });

  describe("Memberships: GET & POST & PATCH /api/v1/businesses/:id/members", () => {
    let businessId: string;

    beforeEach(async () => {
      const res = await request(app)
        .post("/api/v1/businesses")
        .set("Authorization", `Bearer ${ownerToken}`)
        .send({
          name: "Team Biz",
          slug: "team-biz",
          email: "team@biz.test",
          phone: "+111222333",
        });
      businessId = res.body.id;
    });

    it("lists members for authorized business member", async () => {
      const response = await request(app)
        .get(`/api/v1/businesses/${businessId}/members`)
        .set("Authorization", `Bearer ${ownerToken}`);

      expect(response.status).toBe(200);
      expect(response.body).toBeInstanceOf(Array);
      expect(response.body.length).toBe(1);
      expect(response.body[0].role).toBe("OWNER");
      expect(response.body[0].user.email).toBe(ownerEmail);
    });

    it("adds a new member with specified role and status", async () => {
      const response = await request(app)
        .post(`/api/v1/businesses/${businessId}/members`)
        .set("Authorization", `Bearer ${ownerToken}`)
        .send({
          email: managerEmail,
          role: "MANAGER",
          status: "ACTIVE",
        });

      expect(response.status).toBe(201);
      expect(response.body.role).toBe("MANAGER");
      expect(response.body.status).toBe("ACTIVE");
      expect(response.body.user.email).toBe(managerEmail);

      // Verify in member list
      const listRes = await request(app)
        .get(`/api/v1/businesses/${businessId}/members`)
        .set("Authorization", `Bearer ${ownerToken}`);
      expect(listRes.body.length).toBe(2);
    });

    it("returns 404 when trying to add an un-registered email", async () => {
      const response = await request(app)
        .post(`/api/v1/businesses/${businessId}/members`)
        .set("Authorization", `Bearer ${ownerToken}`)
        .send({
          email: "nonexistent@nowhere.test",
          role: "STAFF",
        });

      expect(response.status).toBe(404);
      expect(response.body.error.code).toBe("NOT_FOUND");
    });

    it("returns 409 if user is already a member", async () => {
      await request(app)
        .post(`/api/v1/businesses/${businessId}/members`)
        .set("Authorization", `Bearer ${ownerToken}`)
        .send({
          email: staffEmail,
          role: "STAFF",
        });

      const duplicate = await request(app)
        .post(`/api/v1/businesses/${businessId}/members`)
        .set("Authorization", `Bearer ${ownerToken}`)
        .send({
          email: staffEmail,
          role: "STAFF",
        });

      expect(duplicate.status).toBe(409);
      expect(duplicate.body.error.code).toBe("CONFLICT");
    });

    it("allows owner to update a member role or status", async () => {
      const addRes = await request(app)
        .post(`/api/v1/businesses/${businessId}/members`)
        .set("Authorization", `Bearer ${ownerToken}`)
        .send({
          email: staffEmail,
          role: "STAFF",
          status: "INVITED",
        });

      const memberId = addRes.body.id;

      const updateRes = await request(app)
        .patch(`/api/v1/businesses/${businessId}/members/${memberId}`)
        .set("Authorization", `Bearer ${ownerToken}`)
        .send({
          role: "MANAGER",
          status: "ACTIVE",
        });

      expect(updateRes.status).toBe(200);
      expect(updateRes.body.role).toBe("MANAGER");
      expect(updateRes.body.status).toBe("ACTIVE");
    });

    it("prevents demoting or suspending the only active owner", async () => {
      const membersRes = await request(app)
        .get(`/api/v1/businesses/${businessId}/members`)
        .set("Authorization", `Bearer ${ownerToken}`);

      const ownerMemberId = membersRes.body[0].id;

      const demoteRes = await request(app)
        .patch(`/api/v1/businesses/${businessId}/members/${ownerMemberId}`)
        .set("Authorization", `Bearer ${ownerToken}`)
        .send({
          role: "STAFF",
        });

      expect(demoteRes.status).toBe(409);
      expect(demoteRes.body.error.code).toBe("CONFLICT");
      expect(demoteRes.body.error.message).toContain("last active owner");
    });
  });

  describe("Logo & Cover URL management", () => {
    it("allows owner to create, update, and remove optional logoUrl and coverUrl", async () => {
      const created = await request(app)
        .post("/api/v1/businesses")
        .set("Authorization", `Bearer ${ownerToken}`)
        .send({
          name: "Branded Studio",
          slug: "branded-studio",
          email: "brand@biz.test",
          phone: "+1234567890",
          logoUrl: "https://cdn.example.com/logo.png",
          coverUrl: "https://cdn.example.com/cover.jpg",
        });

      expect(created.status).toBe(201);
      expect(created.body.logoUrl).toBe("https://cdn.example.com/logo.png");
      expect(created.body.coverUrl).toBe("https://cdn.example.com/cover.jpg");

      const updated = await request(app)
        .patch(`/api/v1/businesses/${created.body.id}`)
        .set("Authorization", `Bearer ${ownerToken}`)
        .send({
          logoUrl: "https://cdn.example.com/logo-v2.png",
          coverUrl: null,
        });

      expect(updated.status).toBe(200);
      expect(updated.body.logoUrl).toBe("https://cdn.example.com/logo-v2.png");
      expect(updated.body.coverUrl).toBeNull();

      const removedLogo = await request(app)
        .patch(`/api/v1/businesses/${created.body.id}`)
        .set("Authorization", `Bearer ${ownerToken}`)
        .send({ logoUrl: null });

      expect(removedLogo.status).toBe(200);
      expect(removedLogo.body.logoUrl).toBeNull();
    });

    it("rejects invalid or non-http(s) logoUrl / coverUrl values", async () => {
      const invalid = await request(app)
        .post("/api/v1/businesses")
        .set("Authorization", `Bearer ${ownerToken}`)
        .send({
          name: "Bad URL Studio",
          slug: "bad-url-studio",
          email: "badurl@biz.test",
          phone: "+1234567890",
          logoUrl: "javascript:alert(1)",
        });

      expect(invalid.status).toBe(400);
      expect(invalid.body.error.code).toBe("VALIDATION_ERROR");
    });
  });

  describe("Public Business Directory & Browsing", () => {
    let activeBizOneId: string;

    beforeEach(async () => {
      const biz1 = await request(app)
        .post("/api/v1/businesses")
        .set("Authorization", `Bearer ${ownerToken}`)
        .send({
          name: "Alpha Barber",
          slug: "alpha-barber",
          description: "Classic cuts and shaves",
          email: "alpha@biz.test",
          phone: "+1111111111",
          address: "10 Main St",
          logoUrl: "https://cdn.example.com/alpha-logo.png",
          coverUrl: "https://cdn.example.com/alpha-cover.jpg",
        });
      activeBizOneId = biz1.body.id;

      await request(app)
        .post("/api/v1/businesses")
        .set("Authorization", `Bearer ${ownerToken}`)
        .send({
          name: "Beta Spa",
          slug: "beta-spa",
          description: "Relaxing massages",
          email: "beta@biz.test",
          phone: "+2222222222",
        });

      const suspended = await request(app)
        .post("/api/v1/businesses")
        .set("Authorization", `Bearer ${ownerToken}`)
        .send({
          name: "Hidden Suspended Salon",
          slug: "hidden-suspended",
          email: "suspended@biz.test",
          phone: "+3333333333",
        });

      await request(app)
        .patch(`/api/v1/businesses/${suspended.body.id}`)
        .set("Authorization", `Bearer ${ownerToken}`)
        .send({ status: "SUSPENDED" });
    });

    it("lists active businesses publicly with pagination and search, excluding suspended ones", async () => {
      const listRes = await request(app).get(
        "/api/v1/public/businesses?search=biz&page=1&limit=10"
      );
      expect(listRes.status).toBe(200);
      expect(listRes.body).toHaveProperty("pagination");

      const searchAlpha = await request(app).get(
        "/api/v1/public/businesses?search=Alpha%20Barber&page=1&limit=10"
      );
      expect(searchAlpha.status).toBe(200);
      expect(searchAlpha.body.data).toHaveLength(1);
      expect(searchAlpha.body.data[0]).toMatchObject({
        id: activeBizOneId,
        name: "Alpha Barber",
        slug: "alpha-barber",
        logoUrl: "https://cdn.example.com/alpha-logo.png",
        coverUrl: "https://cdn.example.com/alpha-cover.jpg",
      });
      expect(searchAlpha.body.data[0]).not.toHaveProperty("status");

      const searchSuspended = await request(app).get(
        "/api/v1/public/businesses?search=Hidden%20Suspended"
      );
      expect(searchSuspended.status).toBe(200);
      expect(searchSuspended.body.data).toHaveLength(0);

      const paginated = await request(app).get("/api/v1/public/businesses?page=1&limit=1");
      expect(paginated.status).toBe(200);
      expect(paginated.body.data).toHaveLength(1);
      expect(paginated.body.pagination.limit).toBe(1);
      expect(paginated.body.pagination.total).toBeGreaterThanOrEqual(2);
    });

    it("returns public business details by slug with active services, working hours, and staff", async () => {
      const activeService = await prisma.service.create({
        data: {
          businessId: activeBizOneId,
          name: "Fade Haircut",
          durationMinutes: 30,
          price: "25.00",
          status: "ACTIVE",
        },
      });
      await prisma.service.create({
        data: {
          businessId: activeBizOneId,
          name: "Archived Service",
          durationMinutes: 60,
          price: "99.00",
          status: "INACTIVE",
        },
      });

      const staffRes = await request(app)
        .post(`/api/v1/businesses/${activeBizOneId}/staff`)
        .set("Authorization", `Bearer ${ownerToken}`)
        .send({ email: staffEmail, status: "ACTIVE" });

      await request(app)
        .put(`/api/v1/businesses/${activeBizOneId}/staff/${staffRes.body.id}/services`)
        .set("Authorization", `Bearer ${ownerToken}`)
        .send({ serviceIds: [activeService.id] });

      await request(app)
        .put(`/api/v1/businesses/${activeBizOneId}/working-hours`)
        .set("Authorization", `Bearer ${ownerToken}`)
        .send({
          schedule: [{ dayOfWeek: 1, startTime: "09:00", endTime: "18:00" }],
        });

      const res = await request(app).get("/api/v1/public/businesses/alpha-barber");

      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        id: activeBizOneId,
        name: "Alpha Barber",
        slug: "alpha-barber",
        logoUrl: "https://cdn.example.com/alpha-logo.png",
        coverUrl: "https://cdn.example.com/alpha-cover.jpg",
      });
      expect(res.body.services).toHaveLength(1);
      expect(res.body.services[0].name).toBe("Fade Haircut");
      expect(res.body.workingHours).toHaveLength(7);
      expect(res.body.workingHours[1]).toMatchObject({
        dayOfWeek: 1,
        day: "Monday",
        startTime: "09:00",
        endTime: "18:00",
        isClosed: false,
      });
      expect(res.body.staff).toEqual([
        {
          id: staffRes.body.id,
          firstName: "Staff",
          lastName: "User",
          serviceIds: [activeService.id],
        },
      ]);
      expect(res.body.staff[0]).not.toHaveProperty("email");
    });

    it("returns 404 for unknown slug or suspended business", async () => {
      const missing = await request(app).get("/api/v1/public/businesses/does-not-exist");
      expect(missing.status).toBe(404);

      const suspended = await request(app).get("/api/v1/public/businesses/hidden-suspended");
      expect(suspended.status).toBe(404);
    });
  });
});
