import { describe, it, expect, beforeEach, vi } from 'vitest';
import request from 'supertest';
import app from '../app.js';
import { ensureRoom, getMonthlyParticipantMinutes, createMeetingToken } from '../config/daily.js';
import { resetLiveUsageCache } from '../services/lecture.service.js';
import { createVerifiedOrgAdmin, createCohortWithInstructor, createLectureForCohort } from './helpers.js';

// tests/setup.js mocks config/daily.js; the pure helpers are tested for real.
const { participantMinutes, getLiveClassLimits } = await vi.importActual('../config/daily.js');

const setup = async () => {
  const admin = await createVerifiedOrgAdmin();
  const { cohortId, instructor } = await createCohortWithInstructor(admin);
  const { lectureId } = await createLectureForCohort(cohortId, instructor.cookie, { type: 'Live' });
  return { cohortId, instructor, lectureId };
};
const start = (lectureId, cookie) =>
  request(app).post(`/api/v1/lectures/${lectureId}/live/start`).set('Cookie', cookie);

beforeEach(() => {
  resetLiveUsageCache();
});

describe('participantMinutes', () => {
  it('sums each participant’s own time, rounding up to whole minutes', () => {
    const meetings = [
      { duration: 3600, participants: [{ duration: 3600 }, { duration: 1800 }, { duration: 61 }] },
      { duration: 600, participants: [{ duration: 600 }] }
    ];
    expect(participantMinutes(meetings)).toBe(Math.ceil((3600 + 1800 + 61 + 600) / 60));
  });

  it('counts still-running participants up to now', () => {
    const now = 10_000;
    const meetings = [{ ongoing: true, participants: [{ join_time: now - 300 }, { duration: 120 }] }];
    expect(participantMinutes(meetings, now)).toBe(7);
  });

  it('falls back to duration x peak participants when there is no breakdown', () => {
    expect(participantMinutes([{ duration: 600, max_participants: 5 }])).toBe(50);
  });
});

describe('live class spending guard', () => {
  it('uses safe defaults: 10,000 free minutes, 1,000 reserve, 30 people, 2 hours', () => {
    expect(getLiveClassLimits({})).toEqual({
      freeMinutes: 10000,
      reserveMinutes: 1000,
      maxParticipants: 30,
      maxClassMinutes: 120
    });
    expect(getLiveClassLimits({ DAILY_FREE_MINUTES: '5000', DAILY_MAX_PARTICIPANTS: '10' })).toMatchObject({
      freeMinutes: 5000,
      maxParticipants: 10
    });
  });

  it('caps every room at 30 participants and 2 hours', async () => {
    const { instructor, lectureId } = await setup();
    const before = Math.floor(Date.now() / 1000);
    const res = await start(lectureId, instructor.cookie);
    expect(res.status).toBe(200);
    const [, , exp, opts] = ensureRoom.mock.calls[0];
    expect(opts).toEqual({ maxParticipants: 30 });
    expect(exp - before).toBeGreaterThanOrEqual(120 * 60 - 5);
    expect(exp - before).toBeLessThanOrEqual(120 * 60 + 5);
    expect(createMeetingToken.mock.calls[0][1].expiresAtSeconds).toBeLessThanOrEqual(exp + 5);
  });

  it('refuses to start a class once the free minutes are (nearly) used up', async () => {
    const { instructor, lectureId } = await setup();
    getMonthlyParticipantMinutes.mockResolvedValueOnce(9000);
    const res = await start(lectureId, instructor.cookie);
    expect(res.status).toBe(403);
    expect(res.body.message).toMatch(/Live classes are paused/);
    expect(res.body.message).toMatch(/9000 of 10000/);
    expect(ensureRoom).not.toHaveBeenCalled();
  });

  it('allows a class while usage is below the reserve line', async () => {
    const { instructor, lectureId } = await setup();
    getMonthlyParticipantMinutes.mockResolvedValueOnce(8999);
    expect((await start(lectureId, instructor.cookie)).status).toBe(200);
  });

  it('does not start a class when Daily usage cannot be checked', async () => {
    const { instructor, lectureId } = await setup();
    getMonthlyParticipantMinutes.mockRejectedValueOnce(new Error('Daily down'));
    const res = await start(lectureId, instructor.cookie);
    expect(res.status).toBe(503);
    expect(res.body.message).toMatch(/Couldn't check/);
    expect(ensureRoom).not.toHaveBeenCalled();
  });

  it('lets the instructor re-enter a class that is already live without re-checking', async () => {
    const { instructor, lectureId } = await setup();
    expect((await start(lectureId, instructor.cookie)).status).toBe(200);
    resetLiveUsageCache();
    getMonthlyParticipantMinutes.mockResolvedValueOnce(99999);
    expect((await start(lectureId, instructor.cookie)).status).toBe(200);
  });

  it('asks Daily at most once a minute', async () => {
    const { cohortId, instructor, lectureId } = await setup();
    const other = await createLectureForCohort(cohortId, instructor.cookie, {
      type: 'Live',
      title: 'Second live class'
    });
    await start(lectureId, instructor.cookie);
    await start(other.lectureId, instructor.cookie);
    expect(getMonthlyParticipantMinutes).toHaveBeenCalledTimes(1);
  });
});
