import Module from '../models/module.model.js';
import Lecture from '../models/lecture.model.js';
import Enrollment from '../models/enrollment.model.js';
import User from '../models/user.model.js';
import AppError from '../utils/AppError.js';
import { queueRecordingReadyEmails } from '../queues/email.queue.js';
import {
  getDailyConfig,
  getLiveClassLimits,
  getMonthlyParticipantMinutes,
  liveRoomName,
  ensureRoom,
  createMeetingToken,
  deleteRoom
} from '../config/daily.js';
import {
  getCloudinaryConfig,
  buildRecordingUploadParams,
  parseRecordingPublicId
} from '../config/cloudinary.js';
import { findCohortOrFail, assertCanManageCohort, assertCanViewCohort } from './cohort.service.js';

const shapeLecture = (lecture) => ({
  id: lecture._id,
  organizationId: lecture.organizationId,
  cohortId: lecture.cohortId,
  moduleId: lecture.moduleId,
  title: lecture.title,
  orderIndex: lecture.orderIndex,
  type: lecture.type,
  videoUrl: lecture.videoUrl,
  resourceUrl: lecture.resourceUrl,
  durationInMinutes: lecture.durationInMinutes,
  recordingStatus: lecture.recordingStatus,
  recordingUrl: lecture.recordingUrl,
  liveStatus: lecture.liveStatus,
  createdAt: lecture.createdAt
});

const findModuleOrFail = async ({ moduleId, organizationId }) => {
  const module = await Module.findOne({ _id: moduleId, organizationId });
  if (!module) {
    throw new AppError('Module not found.', 404);
  }
  return module;
};

const findLectureOrFail = async ({ lectureId, organizationId }) => {
  const lecture = await Lecture.findOne({ _id: lectureId, organizationId });
  if (!lecture) {
    throw new AppError('Lecture not found.', 404);
  }
  return lecture;
};

export const createLecture = async ({
  moduleId,
  organizationId,
  user,
  title,
  orderIndex,
  type,
  videoUrl,
  resourceUrl,
  durationInMinutes
}) => {
  const module = await findModuleOrFail({ moduleId, organizationId });
  const cohort = await findCohortOrFail({ cohortId: module.cohortId, organizationId });
  assertCanManageCohort(cohort, user);

  const lecture = await Lecture.create({
    organizationId,
    cohortId: module.cohortId,
    moduleId: module._id,
    title,
    orderIndex,
    type,
    videoUrl,
    resourceUrl,
    durationInMinutes
  });

  return { statusCode: 201, payload: { status: 'success', data: { lecture: shapeLecture(lecture) } } };
};

export const listLectures = async ({ moduleId, organizationId, user }) => {
  const module = await findModuleOrFail({ moduleId, organizationId });
  const cohort = await findCohortOrFail({ cohortId: module.cohortId, organizationId });
  await assertCanViewCohort(cohort, user);

  const lectures = await Lecture.find({ moduleId: module._id }).sort({ orderIndex: 1 });

  return {
    statusCode: 200,
    payload: { status: 'success', results: lectures.length, data: { lectures: lectures.map(shapeLecture) } }
  };
};

export const getLecture = async ({ lectureId, organizationId, user }) => {
  const lecture = await findLectureOrFail({ lectureId, organizationId });
  const cohort = await findCohortOrFail({ cohortId: lecture.cohortId, organizationId });
  await assertCanViewCohort(cohort, user);

  return { statusCode: 200, payload: { status: 'success', data: { lecture: shapeLecture(lecture) } } };
};

export const updateLecture = async ({ lectureId, organizationId, user, updates }) => {
  const lecture = await findLectureOrFail({ lectureId, organizationId });
  const cohort = await findCohortOrFail({ cohortId: lecture.cohortId, organizationId });
  assertCanManageCohort(cohort, user);

  const allowedFields = ['title', 'orderIndex', 'type', 'videoUrl', 'resourceUrl', 'durationInMinutes'];
  for (const field of allowedFields) {
    if (updates[field] !== undefined) lecture[field] = updates[field];
  }
  await lecture.save();

  return { statusCode: 200, payload: { status: 'success', data: { lecture: shapeLecture(lecture) } } };
};

export const deleteLecture = async ({ lectureId, organizationId, user }) => {
  const lecture = await findLectureOrFail({ lectureId, organizationId });
  const cohort = await findCohortOrFail({ cohortId: lecture.cohortId, organizationId });
  assertCanManageCohort(cohort, user);

  await lecture.deleteOne();

  return { statusCode: 200, payload: { status: 'success', message: 'Lecture deleted.' } };
};

export const createRecordingUploadSignature = async ({ lectureId, organizationId, user }) => {
  const config = getCloudinaryConfig();
  if (!config) {
    throw new AppError('Recording uploads are not configured on this server.', 503);
  }

  const lecture = await findLectureOrFail({ lectureId, organizationId });
  const cohort = await findCohortOrFail({ cohortId: lecture.cohortId, organizationId });
  assertCanManageCohort(cohort, user);
  if (lecture.liveStatus === 'live') {
    throw new AppError('End the live class before uploading its recording.', 409);
  }

  const upload = buildRecordingUploadParams({
    organizationId: String(lecture.organizationId),
    lectureId: String(lecture._id),
    config
  });

  // Replacing an existing recording keeps the current one watchable until the
  // new upload finishes processing (the webhook swaps the URL) - and if the
  // new upload never arrives, students don't lose the old one.
  if (lecture.recordingStatus !== 'ready') {
    lecture.recordingStatus = 'pending';
    await lecture.save();
  }

  return { statusCode: 200, payload: { status: 'success', data: { upload } } };
};

// Called by the Cloudinary webhook once an upload has finished processing.
// Idempotent: the conditional update only matches a lecture that isn't
// already `ready`, so a retried delivery never re-notifies the cohort.
export const completeRecordingUpload = async ({ publicId, secureUrl, durationSeconds }) => {
  const parsed = parseRecordingPublicId(publicId);
  if (!parsed || !secureUrl) return { handled: false };

  const set = { recordingStatus: 'ready', recordingUrl: secureUrl };
  if (durationSeconds > 0) set.durationInMinutes = Math.max(1, Math.round(durationSeconds / 60));

  const lecture = await Lecture.findOneAndUpdate(
    { _id: parsed.lectureId, organizationId: parsed.organizationId, recordingStatus: { $ne: 'ready' } },
    { $set: set },
    { new: true }
  );
  if (!lecture) {
    // Already ready: either a retried delivery of the same upload (same URL -
    // nothing to do) or a replacement recording (new versioned URL - swap it
    // in, but students were already told about this lecture's recording).
    const replaced = await Lecture.findOneAndUpdate(
      {
        _id: parsed.lectureId,
        organizationId: parsed.organizationId,
        recordingStatus: 'ready',
        recordingUrl: { $ne: secureUrl }
      },
      { $set: set },
      { new: true }
    );
    return replaced ? { handled: true, lecture: replaced, replaced: true } : { handled: false };
  }

  const enrollments = await Enrollment.find({ cohortId: lecture.cohortId, status: 'Active' }).select(
    'studentId'
  );
  const students = await User.find({
    _id: { $in: enrollments.map((e) => e.studentId) },
    organizationId: lecture.organizationId,
    isActive: true
  }).select('email');

  const cohort = await findCohortOrFail({
    cohortId: lecture.cohortId,
    organizationId: lecture.organizationId
  });
  const link = `${process.env.CLIENT_URL || 'http://localhost:3000'}/cohorts/${cohort._id}`;
  await queueRecordingReadyEmails(
    students.map((s) => s.email),
    lecture.title,
    cohort.title,
    link,
    publicId
  );

  return { handled: true, lecture };
};

// -- Live class (Daily.co) ----------------------------------------------------

const nowSeconds = () => Math.floor(Date.now() / 1000);

// Daily usage is looked up at most once a minute; a burst of "Start class"
// clicks shouldn't each cost an API round trip.
const USAGE_CACHE_MS = 60 * 1000;
let usageCache = { at: 0, minutes: 0 };
export const resetLiveUsageCache = () => {
  usageCache = { at: 0, minutes: 0 };
};

// Refuses to open a new live class once this month's Daily usage is within
// the reserve of the free allowance. If Daily can't be asked, the class is not
// started either: an unknown usage must not turn into an unexpected bill.
const assertLiveMinutesAvailable = async (config) => {
  const { freeMinutes, reserveMinutes } = getLiveClassLimits();
  let used = usageCache.minutes;
  if (Date.now() - usageCache.at > USAGE_CACHE_MS) {
    try {
      used = await getMonthlyParticipantMinutes(config);
      usageCache = { at: Date.now(), minutes: used };
    } catch {
      throw new AppError(
        "Couldn't check this month's live-class minutes right now, so the class was not started. Please try again in a minute.",
        503
      );
    }
  }
  if (used >= freeMinutes - reserveMinutes) {
    throw new AppError(
      `Live classes are paused: this month's free video minutes are used up (${used} of ${freeMinutes}). They reset on the 1st of next month.`,
      403
    );
  }
};

const requireDaily = () => {
  const config = getDailyConfig();
  if (!config) throw new AppError('Live classes are not configured on this server.', 503);
  return config;
};

const findLiveLectureOrFail = async ({ lectureId, organizationId }) => {
  const lecture = await findLectureOrFail({ lectureId, organizationId });
  if (lecture.type !== 'Live') {
    throw new AppError('Only Live lectures can be run as a live class.', 400);
  }
  return lecture;
};

const issueJoin = async ({ config, lecture, user, isOwner }) => {
  const roomName = liveRoomName(lecture._id);
  const roomUrl = `https://${config.domain}.daily.co/${roomName}`;
  const token = await createMeetingToken(config, {
    roomName,
    userId: String(user.id),
    userName: user.name,
    isOwner,
    expiresAtSeconds: nowSeconds() + getLiveClassLimits().maxClassMinutes * 60
  });
  return { roomUrl, token, isOwner };
};

export const startLiveClass = async ({ lectureId, organizationId, user }) => {
  const config = requireDaily();
  const lecture = await findLiveLectureOrFail({ lectureId, organizationId });
  const cohort = await findCohortOrFail({ cohortId: lecture.cohortId, organizationId });
  assertCanManageCohort(cohort, user);

  // Re-entering a class that is already running isn't a new class, so it isn't
  // re-checked against the monthly allowance.
  if (lecture.liveStatus !== 'live') await assertLiveMinutesAvailable(config);

  const { maxParticipants, maxClassMinutes } = getLiveClassLimits();
  await ensureRoom(config, liveRoomName(lecture._id), nowSeconds() + maxClassMinutes * 60, {
    maxParticipants
  });
  lecture.liveStatus = 'live';
  await lecture.save();

  const join = await issueJoin({ config, lecture, user, isOwner: true });
  return { statusCode: 200, payload: { status: 'success', data: { join } } };
};

export const joinLiveClass = async ({ lectureId, organizationId, user }) => {
  const config = requireDaily();
  const lecture = await findLiveLectureOrFail({ lectureId, organizationId });
  const cohort = await findCohortOrFail({ cohortId: lecture.cohortId, organizationId });
  await assertCanViewCohort(cohort, user);

  if (lecture.liveStatus !== 'live') {
    throw new AppError('This class is not live right now.', 409);
  }

  // assertCanManageCohort only restricts Instructors, so Students must be
  // excluded explicitly: only admins and the owning instructor get owner powers.
  const isOwner =
    user.role === 'InstituteAdmin' ||
    (user.role === 'Instructor' && String(cohort.instructorId) === String(user.id));

  const join = await issueJoin({ config, lecture, user, isOwner });
  return { statusCode: 200, payload: { status: 'success', data: { join } } };
};

export const endLiveClass = async ({ lectureId, organizationId, user }) => {
  const config = requireDaily();
  const lecture = await findLiveLectureOrFail({ lectureId, organizationId });
  const cohort = await findCohortOrFail({ cohortId: lecture.cohortId, organizationId });
  assertCanManageCohort(cohort, user);

  await deleteRoom(config, liveRoomName(lecture._id));
  lecture.liveStatus = 'ended';
  await lecture.save();

  return { statusCode: 200, payload: { status: 'success', data: { lecture: shapeLecture(lecture) } } };
};
