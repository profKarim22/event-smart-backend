import { prisma } from "../../lib/prisma.js";
import { AppError } from "../../common/errors.js";
import { aiClient } from "./aiClient.js";
import { stripHtmlLoose as stripHtml } from "../../common/sanitize.js";
import { suggestLogisticsFallback } from "./fallback/logistics.js";
import { scoreVendorMatch } from "./fallback/vendorScoring.js";
import type { LogisticsSuggestInput } from "./ai.schemas.js";
import type { LogisticsServiceItem, RfqVendorCandidate } from "./ai.contract.js";

export class AiLogisticsService {
  // ===========================================================================
  // 3. Logistics Planner
  // ===========================================================================

  public async suggestLogistics(
    organizerId: number,
    input: LogisticsSuggestInput,
    stubMode?: string
  ) {
    // 1. Verify event ownership
    const event = await prisma.event.findUnique({
      where: { id: input.eventId },
      include: {
        category: true,
        venue: true,
        ticketTypes: true,
      },
    });

    if (!event || event.organizerId !== organizerId) {
      throw new AppError(404, "NOT_FOUND", "Event not found");
    }

    // 2. Fetch service taxonomy
    const services = await prisma.service.findMany({
      include: { category: true },
    });
    const serviceMap = new Map(services.map((s) => [s.id, s]));

    const serviceTaxonomy: LogisticsServiceItem[] = services.map((s) => ({
      id: s.id,
      name: s.name,
      categoryName: s.category.name,
    }));

    const capacity =
      event.capacity || event.ticketTypes.reduce((acc, t) => acc + t.capacity, 0) || 100;

    const durationHours = Math.max(
      1,
      Number(((event.endAt.getTime() - event.startAt.getTime()) / (1000 * 60 * 60)).toFixed(1))
    );

    const eventPayload = {
      category: event.category.name,
      format: event.format,
      capacity,
      durationHours,
      city: event.venue?.city || "Cairo",
      venueCapacity: event.venue?.capacity ?? undefined,
    };

    // 3. Try calling AI service with fallback
    try {
      const aiRes = await aiClient.postLogisticsSuggest(
        {
          event: eventPayload,
          estimatedBudget: input.estimatedBudget,
          services: serviceTaxonomy,
        },
        stubMode
      );

      // Golden Rule: Drop unknown serviceIds, clamp quantity 0..1000, cost >= 0
      const validSuggestions = aiRes.suggestions
        .filter((s) => serviceMap.has(s.serviceId))
        .map((s) => {
          const sRecord = serviceMap.get(s.serviceId)!;
          return {
            serviceId: s.serviceId,
            serviceName: sRecord.name,
            categoryName: sRecord.category.name,
            priority: s.priority,
            quantity: Math.max(0, Math.min(1000, Math.floor(s.quantity))),
            estimatedCost: s.estimatedCost ? Math.max(0, s.estimatedCost) : undefined,
            rationale: stripHtml(s.rationale),
          };
        });

      const estimatedTotal =
        aiRes.estimatedTotal ??
        validSuggestions.reduce((acc, s) => acc + (s.estimatedCost || 0), 0);

      // Nothing is persisted and no RFQ is created
      return {
        suggestions: validSuggestions,
        estimatedTotal,
        source: "AI" as const,
      };
    } catch (_err) {
      aiClient.recordFallback();

      const fallbackRes = suggestLogisticsFallback({
        event: eventPayload,
        estimatedBudget: input.estimatedBudget,
        services: serviceTaxonomy,
      });

      const suggestions = fallbackRes.suggestions.map((s) => {
        const sRecord = serviceMap.get(s.serviceId)!;
        return {
          serviceId: s.serviceId,
          serviceName: sRecord.name,
          categoryName: sRecord.category.name,
          priority: s.priority,
          quantity: s.quantity,
          estimatedCost: s.estimatedCost,
          rationale: s.rationale,
        };
      });

      return {
        suggestions,
        estimatedTotal: fallbackRes.estimatedTotal,
        source: "FALLBACK" as const,
      };
    }
  }

  // ===========================================================================
  // 4. RFQ Vendor Matching
  // ===========================================================================

  public async matchVendorsForRfq(organizerId: number, rfqId: number, stubMode?: string) {
    // 1. Verify RFQ ownership and OPEN status
    const rfq = await prisma.serviceRequest.findUnique({
      where: { id: rfqId },
      include: {
        event: { include: { venue: true } },
        service: true,
      },
    });

    if (!rfq || rfq.organizerId !== organizerId) {
      throw new AppError(404, "NOT_FOUND", "RFQ not found");
    }

    if (rfq.status !== "OPEN") {
      throw new AppError(409, "CONFLICT", "RFQ must be OPEN to get vendor matches");
    }

    // 2. Candidates are ONLY VERIFIED companies with RFQ's service in catalog
    const candidateServices = await prisma.companyService.findMany({
      where: {
        serviceId: rfq.serviceId,
        company: { verificationStatus: "VERIFIED" },
      },
      include: {
        company: true,
      },
    });

    if (candidateServices.length === 0) {
      return { matches: [], source: "AI" as const };
    }

    const candidateMap = new Map(candidateServices.map((cs) => [cs.companyId, cs]));

    // Build features for candidate vendors
    const vendorCandidates: RfqVendorCandidate[] = await Promise.all(
      candidateServices.map(async (cs) => {
        const comp = cs.company;

        // Check busy on date: ACCEPTED or IN_PROGRESS order within 1 day of executionDate
        const executionDate = rfq.executionDate;
        const oneDayMs = 24 * 60 * 60 * 1000;
        const dateMin = new Date(executionDate.getTime() - oneDayMs);
        const dateMax = new Date(executionDate.getTime() + oneDayMs);

        const busyOrders = await prisma.serviceOrder.count({
          where: {
            status: { in: ["ACCEPTED", "IN_PROGRESS"] },
            contract: {
              quotation: {
                companyId: comp.userId,
                request: {
                  executionDate: { gte: dateMin, lte: dateMax },
                },
              },
            },
          },
        });

        // Reviews and rating
        const reviews = await prisma.review.findMany({
          where: { companyId: comp.userId },
          select: { ratingOverall: true },
        });

        const completedOrders = await prisma.serviceOrder.count({
          where: {
            status: "COMPLETED",
            contract: {
              quotation: {
                companyId: comp.userId,
              },
            },
          },
        });

        const ratings = reviews.map((r) => r.ratingOverall);
        const ratingAverage =
          ratings.length > 0
            ? Number((ratings.reduce((a, b) => a + b, 0) / ratings.length).toFixed(2))
            : null;

        const pricing = cs.pricingReference ? Number(cs.pricingReference) : undefined;
        const validPricing = pricing && !isNaN(pricing) ? pricing : undefined;

        return {
          companyId: comp.userId,
          servicesMatch: true,
          city: comp.location,
          busyOnDate: busyOrders > 0,
          ratingAverage,
          reviewsCount: ratings.length,
          completedOrders,
          pricingReference: validPricing,
        };
      })
    );

    const rfqPayload = {
      serviceId: rfq.serviceId,
      city: rfq.event.venue?.city || "Cairo",
      executionDate: rfq.executionDate.toISOString(),
      estimatedBudget: rfq.estimatedBudget ? Number(rfq.estimatedBudget) : undefined,
    };

    // 3. Try calling AI service with fallback
    try {
      const aiRes = await aiClient.postRfqMatch(
        {
          rfq: rfqPayload,
          vendors: vendorCandidates,
        },
        stubMode
      );

      // Golden Rule: Candidate set enforcement — drop any vendor not in candidate set!
      const validMatches = aiRes.matches
        .filter((m) => candidateMap.has(m.companyId))
        .map((m) => {
          const cs = candidateMap.get(m.companyId)!;
          return {
            companyId: m.companyId,
            companyName: cs.company.companyName,
            contactPerson: cs.company.contactPerson,
            location: cs.company.location,
            score: Math.max(0, Math.min(100, Number(m.score.toFixed(1)))),
            breakdown: m.breakdown,
          };
        });

      return {
        matches: validMatches,
        source: "AI" as const,
      };
    } catch (_err) {
      aiClient.recordFallback();

      const scored = vendorCandidates.map((v) => scoreVendorMatch(rfqPayload, v));
      scored.sort((a, b) => b.score - a.score);

      const matches = scored.map((m) => {
        const cs = candidateMap.get(m.companyId)!;
        return {
          companyId: m.companyId,
          companyName: cs.company.companyName,
          contactPerson: cs.company.contactPerson,
          location: cs.company.location,
          score: m.score,
          breakdown: m.breakdown,
        };
      });

      return {
        matches,
        source: "FALLBACK" as const,
      };
    }
  }
}

export const aiLogisticsService = new AiLogisticsService();
