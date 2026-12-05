import { Worker } from 'bullmq';
import connection from '../config/redis.js';
import {
  sendVerificationEmail,
  sendPasswordResetEmail,
  sendInvitationEmail,
  sendRecordingReadyEmail
} from '../utils/email.js';

const jobHandlers = {
  verification: (data) => sendVerificationEmail(data.email, data.code),
  'password-reset': (data) => sendPasswordResetEmail(data.email, data.code),
  invitation: (data) => sendInvitationEmail(data.email, data.inviteLink, data.orgName, data.role),
  'recording-ready': (data) =>
    sendRecordingReadyEmail(data.email, data.lectureTitle, data.cohortTitle, data.link)
};

// Builds the BullMQ email worker. Used by the standalone worker process
// (npm run worker) and, on hosts with no free background-worker plan
// (Render free tier), inside the API process when RUN_EMAIL_WORKER=true.
export const startEmailWorker = () => {
  const worker = new Worker(
    'email',
    async (job) => {
      const handler = jobHandlers[job.name];
      if (!handler) {
        throw new Error(`Unknown email job type: ${job.name}`);
      }
      await handler(job.data);
    },
    { connection }
  );

  worker.on('completed', (job) => {
    console.log(`Email job ${job.id} (${job.name}) completed`);
  });

  worker.on('failed', (job, err) => {
    console.error(`Email job ${job?.id} (${job?.name}) failed: ${err.message}`);
  });

  console.log('Email worker started, waiting for jobs...');
  return worker;
};

export const shouldRunWorkerInApi = (env = process.env) =>
  String(env.RUN_EMAIL_WORKER || '').toLowerCase() === 'true';
