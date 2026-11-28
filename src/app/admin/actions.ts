"use server";

import { revalidatePath } from "next/cache";
import { getSessionUser } from "@/lib/auth/session";
import {
  saveLecture,
  getLectureByIdOrSlug,
  deleteLecture,
  saveSeries,
  getSeriesByIdOrSlug,
  deleteSeries,
  reorderSeriesLectures,
  removeLectureFromSeries,
  saveArticle,
  getArticleByIdOrSlug,
  deleteArticle,
  saveFatwa,
  getFatwaByIdOrSlug,
  deleteFatwa,
  saveCourse,
  getCourseByIdOrSlug,
  renameCourseSlug,
  getCourseExam,
  saveCourseExam,
  deleteCourseExam,
  updateEnrollmentStatus,
  deleteCourseEnrollment,
  deleteCertificate,
  deleteCourse,
  saveBook,
  deleteBook,
  saveEvent,
  getEventByIdOrSlug,
  getEventTest,
  saveEventTest,
  setEventTestOpen,
  deleteEventTest,
  deleteEvent,
  saveMediaItem,
  deleteMediaItem,
  updateInquiryStatus,
  getInquiryById,
  saveInquiryResponse,
  markInquiryResponseEmailSent,
  deleteInquiry,
  getProfile,
  updateProfile,
  updateJourney,
  updateQualifications,
  issueCertificate,
  revokeCertificate,
  updateEventRegistrationStatus,
  deleteEventRegistration,
  importDatabaseJson,
  resetDatabase,
} from "@/lib/db/repository";
import { mediaRefFromUrl } from "@/lib/media-ref";
import { oembedEndpoint, parseMediaUrl } from "@/lib/media-source";
import { estimateReadingMinutes } from "@/lib/rich-text";
import { prepareArticleBody, renderArticleBody } from "@/lib/rich-text-server";
import { UserError } from "@/lib/user-error";
import { publicFatwaUrl, sendInquiryResponseEmail } from "@/lib/inquiry-email";
import type { SectionMap } from "@/lib/api/types";
import type { JourneyMilestone, QualificationRecord } from "@/lib/db/types";

async function assertAuthenticated() {
  const session = await getSessionUser();
  if (!session) {
    throw new Error("Unauthorized access. Admin session required.");
  }
}

type Failure = { success: false; error: string };

/** Runs an action body, returning expected (user-facing) errors as a result instead of throwing. */
async function guarded<T>(fn: () => Promise<T>): Promise<T | Failure> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof UserError) return { success: false, error: err.message };
    throw err;
  }
}

function refreshCache() {
  try {
    revalidatePath("/", "layout");
  } catch {
    // Ignore outside active request
  }
}

// ── Lecture Actions ──

/** Resolves the series a lecture belongs to from the database (title and next position), not from the client. */
async function resolveLectureSeries(lectureId: string | undefined, seriesId: string | undefined) {
  if (!seriesId) return null;
  const series = await getSeriesByIdOrSlug(seriesId);
  if (!series) throw new UserError("Selected series no longer exists.");
  const current = lectureId ? series.lectures?.find((l) => l.id === lectureId) : undefined;
  const position = current?.series?.position ?? (series.lectures?.length ?? 0) + 1;
  return { id: series.id, title: series.title, position };
}

export async function saveLectureAction(data: {
  status?: "draft" | "published";
  id?: string;
  title: string;
  slug: string;
  summary?: string;
  videoUrl?: string;
  audioUrl?: string;
  durationSeconds?: number;
  transcript?: string;
  /** undefined keeps the current cover; an empty string removes it. */
  coverUrl?: string;
  seriesId?: string;
  categories?: string[];
  tags?: string[];
  publishedAt?: string;
}) {
  await assertAuthenticated();
  return guarded(async () => {
    const existingLecture = data.id ? await getLectureByIdOrSlug(data.id) : null;
    const lecture = await saveLecture({
      status: data.status,
      id: data.id,
      title: data.title,
      slug: data.slug,
      summary: data.summary || null,
      duration_seconds: data.durationSeconds || null,
      published_at: data.publishedAt || new Date().toISOString(),
      media: {
        video: data.videoUrl || null,
        audio: data.audioUrl || null,
        transcript: data.transcript || null,
      },
      series: await resolveLectureSeries(data.id, data.seriesId),
      cover: data.coverUrl !== undefined ? await mediaRefFromUrl(data.coverUrl, "image") : existingLecture?.cover ?? null,
    categories: data.categories ?? [],
      tags: data.tags || [],
    });

    refreshCache();
    return { success: true as const, lecture };
  });
}

export async function deleteLectureAction(id: string) {
  await assertAuthenticated();
  const deleted = await deleteLecture(id);
  refreshCache();
  return { success: deleted };
}

// ── Series Actions ──

export async function saveSeriesAction(data: {
  status?: "draft" | "published";
  id?: string;
  title: string;
  slug: string;
  description?: string;
  lectureCount?: number;
  coverUrl?: string;
}) {
  await assertAuthenticated();
  return guarded(async () => {
    const series = await saveSeries({
      status: data.status,
      id: data.id,
      title: data.title,
      slug: data.slug,
      description: data.description || null,
      lecture_count: data.lectureCount || 0,
      cover: await mediaRefFromUrl(data.coverUrl, "image"),
    });

    refreshCache();
    return { success: true as const, series };
  });
}

export async function deleteSeriesAction(id: string) {
  await assertAuthenticated();
  const deleted = await deleteSeries(id);
  refreshCache();
  return { success: deleted };
}

// ── Playlist & Folder Actions (alias & extended reordering) ──

export const savePlaylistAction = saveSeriesAction;
export const deletePlaylistAction = deleteSeriesAction;

/**
 * Reorders derses/lectures in a folder/playlist to exact sequential numbers 1..N.
 */
export async function reorderPlaylistLecturesAction(playlistId: string, orderedLectureIds: string[]) {
  await assertAuthenticated();
  return guarded(async () => {
    const series = await reorderSeriesLectures(playlistId, orderedLectureIds);
    refreshCache();
    return { success: true as const, series };
  });
}

/**
 * Detaches a ders/lecture from its parent folder/playlist.
 */
export async function removeLectureFromPlaylistAction(lectureId: string) {
  await assertAuthenticated();
  return guarded(async () => {
    await removeLectureFromSeries(lectureId);
    refreshCache();
    return { success: true as const };
  });
}

// ── Article Actions ──

export async function saveArticleAction(data: {
  status?: "draft" | "published";
  id?: string;
  title: string;
  slug: string;
  summary?: string;
  /** What the Sheikh typed (text) or older raw HTML (html). */
  bodySource: string;
  bodyFormat: "text" | "html";
  /** Leave undefined to calculate it from the text. */
  readingMinutes?: number;
  categories?: string[];
  tags?: string[];
  coverUrl?: string;
  publishedAt?: string;
}) {
  await assertAuthenticated();
  return guarded(async () => {
    const existing = data.id ? await getArticleByIdOrSlug(data.id) : null;
    const article = await saveArticle({
      status: data.status,
      id: data.id,
      title: data.title,
      slug: data.slug,
      summary: data.summary || null,
      // Always sanitised on the server, whatever the browser sent.
      body: prepareArticleBody({ source: data.bodySource, format: data.bodyFormat }),
      reading_minutes: data.readingMinutes || estimateReadingMinutes(data.bodySource),
      categories: data.categories ?? [],
      tags: data.tags || [],
      // Editing must not change the date the article was first published.
      published_at: data.publishedAt || existing?.published_at || new Date().toISOString(),
      cover: await mediaRefFromUrl(data.coverUrl, "image"),
    });

    refreshCache();
    return { success: true as const, article };
  });
}

/** Sanitised preview of older HTML articles (text articles preview in the browser). */
export async function renderArticlePreview(html: string): Promise<string> {
  await assertAuthenticated();
  return renderArticleBody(html);
}

export async function deleteArticleAction(id: string) {
  await assertAuthenticated();
  const deleted = await deleteArticle(id);
  refreshCache();
  return { success: deleted };
}

// ── Fatwa Actions ──

export async function saveFatwaAction(data: {
  status?: "draft" | "published";
  id?: string;
  title: string;
  slug: string;
  summary?: string;
  question: string;
  answer: string;
  categories?: string[];
  tags?: string[];
  publishedAt?: string;
}) {
  await assertAuthenticated();
  return guarded(async () => {
    const fatwa = await saveFatwa({
      status: data.status,
      id: data.id,
      title: data.title,
      slug: data.slug,
      summary: data.summary || null,
      question: data.question,
      answer: data.answer,
      categories: data.categories ?? [],
      tags: data.tags || [],
      published_at: data.publishedAt || new Date().toISOString(),
    });

    refreshCache();
    return { success: true as const, fatwa };
  });
}

export async function deleteFatwaAction(id: string) {
  await assertAuthenticated();
  const deleted = await deleteFatwa(id);
  refreshCache();
  return { success: deleted };
}

// ── Course Actions ──

export async function saveCourseAction(data: {
  status?: "draft" | "published";
  id?: string;
  title: string;
  slug: string;
  summary?: string;
  description?: string;
  enrolmentOpen?: boolean;
  lessons?: { id?: string; title: string; summary?: string; durationMinutes?: number }[];
  coverUrl?: string;
  categories?: string[];
  tags?: string[];
  publishedAt?: string;
}) {
  await assertAuthenticated();
  return guarded(async () => {
    const existing = data.id ? await getCourseByIdOrSlug(data.id) : null;
    // Lessons omitted by the caller are left untouched rather than wiped.
    const lessons = data.lessons
      ? data.lessons
          .filter((l) => l.title.trim())
          .map((l, i) => ({
            object: "lesson" as const,
            id: l.id || `lsn_${Date.now().toString(36)}_${i + 1}`,
            title: l.title.trim(),
            summary: l.summary?.trim() || null,
            duration_seconds: l.durationMinutes ? Math.round(l.durationMinutes * 60) : null,
            position: i + 1,
          }))
      : existing?.lessons ?? [];

    const course = await saveCourse({
      status: data.status,
      id: data.id,
      title: data.title,
      slug: data.slug,
      summary: data.summary || null,
      description: data.description || null,
      enrolment_open: data.enrolmentOpen ?? true,
      lessons,
      cover: await mediaRefFromUrl(data.coverUrl, "image"),
      categories: data.categories ?? [],
      tags: data.tags || [],
      published_at: data.publishedAt || existing?.published_at || new Date().toISOString(),
    });
    if (existing) await renameCourseSlug(existing.slug, course.slug);

    refreshCache();
    return { success: true as const, course };
  });
}

export async function deleteCourseAction(id: string) {
  await assertAuthenticated();
  const deleted = await deleteCourse(id);
  refreshCache();
  return { success: deleted };
}

// ── Library (Book) Actions ──

export async function saveBookAction(data: {
  status?: "draft" | "published";
  id?: string;
  title: string;
  slug: string;
  summary?: string;
  description?: string;
  author?: string;
  publisher?: string;
  year?: number;
  isbn?: string;
  kind?: "book" | "document" | "recommended_text";
  coverUrl?: string;
  fileUrl?: string;
  externalUrl?: string;
  categories?: string[];
  tags?: string[];
}) {
  await assertAuthenticated();
  return guarded(async () => {
    const book = await saveBook({
      status: data.status,
      id: data.id,
      title: data.title,
      slug: data.slug,
      summary: data.summary || null,
      description: data.description || null,
      author: data.author || null,
      publisher: data.publisher || null,
      year: data.year || null,
      isbn: data.isbn || null,
      kind: data.kind || "document",
      cover: await mediaRefFromUrl(data.coverUrl, "image"),
      file: await mediaRefFromUrl(data.fileUrl, "document"),
      external_url: data.externalUrl || null,
      categories: data.categories || ["treatise"],
      tags: data.tags || [],
    });

    refreshCache();
    return { success: true as const, book };
  });
}

export async function deleteBookAction(id: string) {
  await assertAuthenticated();
  const deleted = await deleteBook(id);
  refreshCache();
  return { success: deleted };
}

// ── Event Actions ──

export async function saveEventAction(data: {
  status?: "draft" | "published";
  id?: string;
  title: string;
  slug: string;
  summary?: string;
  description?: string;
  startsAt: string;
  endsAt?: string;
  timezone?: string;
  venueName?: string;
  venueAddress?: string;
  onlineUrl?: string;
  registrationRequired?: boolean;
  capacity?: number;
  coverUrl?: string;
  categories?: string[];
  tags?: string[];
}) {
  await assertAuthenticated();
  return guarded(async () => {
    const event = await saveEvent({
      status: data.status,
      id: data.id,
      title: data.title,
      slug: data.slug,
      summary: data.summary || null,
      description: data.description || null,
      starts_at: data.startsAt,
      ends_at: data.endsAt || null,
      timezone: data.timezone || "Africa/Addis_Ababa",
      venue_name: data.venueName || null,
      venue_address: data.venueAddress || null,
      online_url: data.onlineUrl || null,
      registration_required: data.registrationRequired ?? false,
      capacity: data.capacity || null,
      cover: await mediaRefFromUrl(data.coverUrl, "image"),
      categories: data.categories || ["khutbah"],
      tags: data.tags || [],
    });

    refreshCache();
    return { success: true as const, event };
  });
}

export async function deleteEventAction(id: string) {
  await assertAuthenticated();
  const deleted = await deleteEvent(id);
  refreshCache();
  return { success: deleted };
}

export async function getEventTestAction(eventSlug: string) {
  await assertAuthenticated();
  return getEventTest(eventSlug);
}

export async function importEventTestAction(eventSlug: string, rawJson: string) {
  await assertAuthenticated();
  return guarded(async () => {
    if (rawJson.length > 1_000_000) throw new UserError("Test file must be smaller than 1 MB.");
    const event = await getEventByIdOrSlug(eventSlug.trim());
    if (!event) throw new UserError("Choose an existing event by its slug first.");
    let input: any;
    try { input = JSON.parse(rawJson); } catch { throw new UserError("The test file is not valid JSON."); }
    if (!input || !Array.isArray(input.questions) || input.questions.length < 1 || input.questions.length > 200) {
      throw new UserError("A test must contain between 1 and 200 questions.");
    }
    const passing = Math.round(Number(input.passing_percentage ?? 70));
    if (passing < 1 || passing > 100) throw new UserError("Passing percentage must be between 1 and 100.");
    const questions = input.questions.map((q: any, i: number) => {
      if (!q || typeof q.question !== "string" || !q.question.trim() || !Array.isArray(q.options) || q.options.length < 2 || q.options.length > 10) {
        throw new UserError(`Question ${i + 1} needs text and 2–10 answer options.`);
      }
      const options = q.options.map((o: unknown) => typeof o === "string" ? o.trim() : "");
      const correct = Number(q.correct_option_index);
      if (options.some((o: string) => !o) || !Number.isInteger(correct) || correct < 0 || correct >= options.length) {
        throw new UserError(`Question ${i + 1} has invalid options or correct_option_index.`);
      }
      return { id: `q${i + 1}`, question: q.question.trim().slice(0, 2000), options, correct_option_index: correct, ...(typeof q.explanation === "string" && q.explanation.trim() ? { explanation: q.explanation.trim().slice(0, 1000) } : {}) };
    });
    await saveEventTest(event.slug, { passing_percentage: passing, questions });
    refreshCache();
    return { success: true as const, count: questions.length, eventSlug: event.slug };
  });
}

export async function deleteEventTestAction(eventSlug: string) {
  await assertAuthenticated();
  const deleted = await deleteEventTest(eventSlug);
  refreshCache();
  return { success: deleted };
}

export async function setEventTestOpenAction(eventSlug: string, isOpen: boolean) {
  await assertAuthenticated();
  const event = await getEventByIdOrSlug(eventSlug.trim());
  if (!event) return { success: false as const, error: "Event not found." };
  const updated = await setEventTestOpen(event.slug, isOpen);
  if (!updated) return { success: false as const, error: "No test is attached to this event." };
  refreshCache();
  return { success: true as const, isOpen };
}

// ── Media Actions ──

export async function saveMediaAction(data: {
  id?: string;
  url: string;
  kind?: "image" | "audio" | "video" | "document";
  title?: string;
  description?: string;
  thumbnailUrl?: string;
}) {
  await assertAuthenticated();
  return guarded(async () => {
    const ref = await mediaRefFromUrl(data.url, data.kind || "image", {
      id: data.id,
      title: data.title?.trim() || null,
      description: data.description?.trim() || null,
      thumbnail_url: data.thumbnailUrl?.trim() || null,
    });
    if (!ref) throw new UserError("A media URL is required.");
    const media = await saveMediaItem(ref);

    refreshCache();
    return { success: true as const, media };
  });
}

export async function deleteMediaAction(id: string) {
  await assertAuthenticated();
  const deleted = await deleteMediaItem(id);
  refreshCache();
  return { success: deleted };
}

// ── Inquiry Actions ──

export async function updateInquiryStatusAction(
  id: string,
  status: "pending" | "answered" | "archived",
  notes?: string
) {
  await assertAuthenticated();
  const updated = await updateInquiryStatus(id, status, notes);
  refreshCache();
  return { success: Boolean(updated), inquiry: updated };
}

export async function deleteInquiryAction(id: string) {
  await assertAuthenticated();
  const deleted = await deleteInquiry(id);
  refreshCache();
  return { success: deleted };
}

export async function replyToInquiryAction(data: {
  inquiryId: string;
  answer: string;
  visibility: "public" | "private";
  title?: string;
  slug?: string;
  category?: string;
}) {
  await assertAuthenticated();
  const inquiry = await getInquiryById(data.inquiryId);
  if (!inquiry) return { success: false as const, error: "This inquiry no longer exists." };

  const answer = data.answer.trim();
  if (answer.length < 2 || answer.length > 20000) {
    return { success: false as const, error: "The response must be between 2 and 20,000 characters." };
  }
  if (data.visibility !== "public" && data.visibility !== "private") {
    return { success: false as const, error: "Choose a public or private response." };
  }
  if (data.visibility === "private" && !inquiry.email) {
    return { success: false as const, error: "A private email reply requires the asker’s email address." };
  }

  if (data.visibility === "private" && inquiry.response_visibility === "public" && inquiry.response_fatwa_slug) {
    const previouslyPublished = await getFatwaByIdOrSlug(inquiry.response_fatwa_slug);
    if (previouslyPublished) await deleteFatwa(previouslyPublished.id);
  }

  let publicUrl: string | undefined;
  let fatwaSlug: string | undefined;
  if (data.visibility === "public") {
    const title = data.title?.trim() || inquiry.question.slice(0, 120);
    const slug = data.slug?.trim().toLowerCase();
    if (!title || !slug || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
      return { success: false as const, error: "Provide a title and a URL slug using lowercase letters, numbers, and hyphens." };
    }
    const existingFatwa = await getFatwaByIdOrSlug(slug);
    if (existingFatwa && inquiry.response_fatwa_slug !== slug) {
      return { success: false as const, error: "That public URL is already in use. Choose another slug." };
    }
    const fatwa = await saveFatwa({
      id: existingFatwa?.id,
      title,
      slug,
      summary: inquiry.question.slice(0, 500),
      question: inquiry.question,
      answer,
      locale: inquiry.locale,
      direction: ["ar"].includes(inquiry.locale) ? "rtl" : "ltr",
      categories: data.category ? [data.category] : ["inquiry"],
      tags: ["community-question"],
      published_at: new Date().toISOString(),
      status: "published",
    });
    fatwaSlug = fatwa.slug;
    publicUrl = publicFatwaUrl(fatwa.slug, inquiry.locale);
  }

  const updated = await saveInquiryResponse({
    id: inquiry.id,
    answer,
    visibility: data.visibility,
    fatwaSlug,
    // Clear a prior delivery stamp when the answer is edited; only a fresh send restores it.
  });
  if (!updated) return { success: false as const, error: "The response could not be saved." };
  refreshCache();

  if (!inquiry.email) {
    return { success: true as const, emailSent: false, emailError: "No email address was provided.", publicUrl, response: updated };
  }
  try {
    await sendInquiryResponseEmail({
      to: inquiry.email,
      name: inquiry.name,
      question: inquiry.question,
      answer,
      visibility: data.visibility,
      publicUrl,
    });
    const sentAt = new Date().toISOString();
    await markInquiryResponseEmailSent(inquiry.id, sentAt);
    return { success: true as const, emailSent: true, response: { ...updated, response_email_sent_at: sentAt }, publicUrl };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Email could not be delivered.";
    return { success: true as const, emailSent: false, emailError: message, response: updated, publicUrl };
  }
}

export async function convertInquiryToFatwaAction(data: {
  inquiryId: string;
  title: string;
  slug: string;
  question?: string;
  answer: string;
  category?: string;
}) {
  await assertAuthenticated();

  const fatwa = await saveFatwa({
    title: data.title,
    slug: data.slug,
    summary: data.title,
    question: data.question || data.title,
    answer: data.answer,
    categories: data.category ? [data.category] : [],
    published_at: new Date().toISOString(),
  });

  await updateInquiryStatus(data.inquiryId, "answered", `Converted to public Fatwa: ${fatwa.slug}`);
  refreshCache();

  return { success: true, fatwa };
}

// ── Profile Actions ──

export async function updateProfileAction(data: {
  name: string;
  headline?: string;
  biography?: string;
  location?: string;
  photoUrl?: string;
  socials?: Record<string, string | undefined>;
  sections?: Partial<SectionMap>;
}) {
  await assertAuthenticated();

  const current = await getProfile();
  const socials = { ...current.socials };
  for (const [key, value] of Object.entries(data.socials ?? {})) socials[key] = value?.trim() ?? "";

  const profile = await updateProfile({
    name: data.name,
    headline: data.headline || null,
    biography: data.biography || null,
    location: data.location || null,
    socials,
    sections: { ...current.sections, ...data.sections },
    ...(data.photoUrl !== undefined && { photo: await mediaRefFromUrl(data.photoUrl, "image", { id: "med_portrait_custom" }) }),
  });

  refreshCache();
  return { success: true, profile };
}

export async function updateJourneyAction(milestones: JourneyMilestone[]) {
  await assertAuthenticated();
  const journey = await updateJourney(milestones);
  refreshCache();
  return { success: true, journey };
}

export async function updateQualificationsAction(qualifications: QualificationRecord[]) {
  await assertAuthenticated();
  const quals = await updateQualifications(qualifications);
  refreshCache();
  return { success: true, qualifications: quals };
}

// ── Backup Actions ──

export async function restoreDatabaseAction(jsonString: string) {
  await assertAuthenticated();
  try {
    await importDatabaseJson(jsonString);
    refreshCache();
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err.message || "Failed to parse database JSON." };
  }
}

export async function resetDatabaseAction() {
  await assertAuthenticated();
  await resetDatabase();
  refreshCache();
  return { success: true };
}

// ── Certificate & Registration Admin Actions ──

export async function revokeCertificateAction(id: string, reason?: string) {
  await assertAuthenticated();
  const cert = await revokeCertificate(id, reason);
  refreshCache();
  return { success: Boolean(cert), certificate: cert };
}

export async function issueCertificateAction(data: {
  course_id: string;
  course_slug: string;
  course_title: string;
  student_name: string;
  student_email: string;
  score_percentage: number;
  grade_title?: string;
}) {
  await assertAuthenticated();
  const cert = await issueCertificate(data);
  refreshCache();
  return { success: true, certificate: cert };
}

export async function updateEventRegistrationStatusAction(
  id: string,
  status: "confirmed" | "cancelled" | "attended"
) {
  await assertAuthenticated();
  const updated = await updateEventRegistrationStatus(id, status);
  refreshCache();
  return { success: Boolean(updated), registration: updated };
}

export async function deleteEventRegistrationAction(id: string) {
  await assertAuthenticated();
  const deleted = await deleteEventRegistration(id);
  refreshCache();
  return { success: deleted };
}

// ── Course exam, enrollment & certificate management ──

export interface ExamInput {
  passingPercentage: number;
  questions: { id?: string; question: string; options: string[]; correctOptionIndex: number; explanation?: string }[];
}

export async function getCourseExamAction(courseSlug: string): Promise<ExamInput | null> {
  await assertAuthenticated();
  const exam = await getCourseExam(courseSlug);
  if (!exam) return null;
  return {
    passingPercentage: exam.passing_percentage,
    questions: exam.questions.map((q) => ({
      id: q.id,
      question: q.question,
      options: q.options,
      correctOptionIndex: q.correct_option_index,
      explanation: q.explanation,
    })),
  };
}

export async function saveCourseExamAction(courseSlug: string, input: ExamInput) {
  await assertAuthenticated();
  return guarded(async () => {    const course = await getCourseByIdOrSlug(courseSlug);
    if (!course) throw new UserError("Course not found.");

    const passing = Math.round(input.passingPercentage);
    if (!(passing >= 1 && passing <= 100)) throw new UserError("Passing percentage must be between 1 and 100.");
    if (input.questions.length === 0) throw new UserError("Add at least one question.");

    const questions = input.questions.map((q, i) => {
      const options = q.options.map((o) => o.trim()).filter(Boolean);
      if (!q.question.trim()) throw new UserError(`Question ${i + 1} has no text.`);
      if (options.length < 2) throw new UserError(`Question ${i + 1} needs at least two options.`);
      // The correct index refers to the trimmed list, so remap it if blank options were dropped.
      const correctText = q.options[q.correctOptionIndex]?.trim();
      const correct = options.indexOf(correctText ?? "");
      if (correct < 0) throw new UserError(`Question ${i + 1} needs a correct answer selected.`);
      return {
        id: q.id || `q${i + 1}`,
        question: q.question.trim(),
        options,
        correct_option_index: correct,
        ...(q.explanation?.trim() && { explanation: q.explanation.trim() }),
      };
    });

    await saveCourseExam(course.slug, { course_id: course.id, passing_percentage: passing, questions });
    refreshCache();
    return { success: true as const };
  });
}

export async function deleteCourseExamAction(courseSlug: string) {
  await assertAuthenticated();
  const deleted = await deleteCourseExam(courseSlug);
  refreshCache();
  return { success: deleted };
}

export async function updateEnrollmentStatusAction(id: string, status: "enrolled" | "in_progress" | "completed") {
  await assertAuthenticated();
  const ok = await updateEnrollmentStatus(id, status);
  refreshCache();
  return { success: ok };
}

export async function deleteEnrollmentAction(id: string) {
  await assertAuthenticated();
  const deleted = await deleteCourseEnrollment(id);
  refreshCache();
  return { success: deleted };
}

export async function deleteCertificateAction(id: string) {
  await assertAuthenticated();
  const deleted = await deleteCertificate(id);
  refreshCache();
  return { success: deleted };
}

// ── Link helper: title and picture for a pasted video link ──

export async function fetchMediaMetadata(url: string): Promise<{ success: true; title?: string; author?: string; thumbnailUrl?: string }> {
  await assertAuthenticated();
  const parsed = parseMediaUrl(url);
  const soft = { success: true as const, thumbnailUrl: parsed.thumbnailUrl };
  // Only youtube.com / tiktok.com oEmbed endpoints are ever contacted; the pasted URL is just a query value.
  const endpoint = oembedEndpoint(parsed);
  if (!endpoint) return soft;
  try {
    const res = await fetch(endpoint, { signal: AbortSignal.timeout(4000), redirect: "error", cache: "no-store", headers: { accept: "application/json" } });
    if (!res.ok) return soft;
    const text = await res.text();
    if (text.length > 200_000) return soft;
    const json = JSON.parse(text) as { title?: unknown; author_name?: unknown; thumbnail_url?: unknown };
    const clamp = (v: unknown, n: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, n) : undefined);
    const thumb = clamp(json.thumbnail_url, 500);
    return {
      success: true,
      title: clamp(json.title, 200),
      author: clamp(json.author_name, 120),
      thumbnailUrl: thumb && /^https:\/\//.test(thumb) ? thumb : parsed.thumbnailUrl,
    };
  } catch {
    return soft;
  }
}
