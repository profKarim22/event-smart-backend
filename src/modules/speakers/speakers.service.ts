import { prisma } from "../../lib/prisma.js";
import { AppError } from "../../common/errors.js";
import type { CreateSpeakerInput, UpdateSpeakerInput } from "./speakers.schemas.js";

const speakerSelect = {
  id: true,
  organizerId: true,
  name: true,
  bio: true,
  photoPath: true,
  cvPath: true,
  linkedinUrl: true,
  createdAt: true,
};

export class SpeakersService {
  async create(userId: number, input: CreateSpeakerInput) {
    const organizer = await prisma.organizer.findUnique({ where: { userId } });
    if (!organizer) {
      throw new AppError(
        403,
        "ORGANIZER_PROFILE_REQUIRED",
        "Only organizer accounts can manage speakers"
      );
    }

    return prisma.speaker.create({
      data: {
        organizerId: userId,
        name: input.name,
        bio: input.bio ?? null,
        photoPath: input.photoPath ?? null,
        cvPath: input.cvPath ?? null,
        linkedinUrl: input.linkedinUrl ?? null,
      },
      select: speakerSelect,
    });
  }

  async listOwn(userId: number) {
    return prisma.speaker.findMany({
      where: { organizerId: userId },
      select: speakerSelect,
      orderBy: [{ name: "asc" }, { id: "asc" }],
    });
  }

  async update(userId: number, id: number, input: UpdateSpeakerInput) {
    const speaker = await prisma.speaker.findFirst({
      where: { id, organizerId: userId },
    });
    if (!speaker) {
      throw new AppError(404, "SPEAKER_NOT_FOUND", "Speaker not found");
    }

    return prisma.speaker.update({
      where: { id },
      data: {
        name: input.name,
        bio: input.bio !== undefined ? input.bio : speaker.bio,
        photoPath: input.photoPath !== undefined ? input.photoPath : speaker.photoPath,
        cvPath: input.cvPath !== undefined ? input.cvPath : speaker.cvPath,
        linkedinUrl: input.linkedinUrl !== undefined ? input.linkedinUrl : speaker.linkedinUrl,
      },
      select: speakerSelect,
    });
  }

  async delete(userId: number, id: number) {
    const speaker = await prisma.speaker.findFirst({
      where: { id, organizerId: userId },
    });
    if (!speaker) {
      throw new AppError(404, "SPEAKER_NOT_FOUND", "Speaker not found");
    }

    const linkedCount = await prisma.eventSpeaker.count({
      where: { speakerId: id },
    });
    if (linkedCount > 0) {
      throw new AppError(
        409,
        "SPEAKER_IN_USE",
        `Cannot delete speaker: speaker is linked to ${linkedCount} event(s)`
      );
    }

    await prisma.speaker.delete({ where: { id } });
    return { deleted: true };
  }
}

export const speakersService = new SpeakersService();
