import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import authRoutes from './routes/user.routes.js';
import organizationRoutes from './routes/organization.routes.js';
import invitationRoutes from './routes/invitation.routes.js';
import userManagementRoutes from './routes/userManagement.routes.js';
import cohortRoutes from './routes/cohort.routes.js';
import moduleRoutes from './routes/module.routes.js';
import lectureRoutes from './routes/lecture.routes.js';
import enrollmentRoutes from './routes/enrollment.routes.js';
import assignmentRoutes from './routes/assignment.routes.js';
import submissionRoutes from './routes/submission.routes.js';
import questionRoutes from './routes/question.routes.js';
import webhookRoutes from './routes/webhook.routes.js';
import healthRoutes from './routes/health.routes.js';
import { globalErrorHandler, notFoundHandler } from './middlewares/error.middleware.js';
import { generalLimiter, sanitizeInput, getTrustProxy } from './middlewares/security.middleware.js';
import { requestLogger } from './middlewares/requestLogger.middleware.js';

const app = express();

// Real visitor IPs behind the hosting proxy (see getTrustProxy).
app.set('trust proxy', getTrustProxy());

app.use(requestLogger);
app.use(helmet());
// Mounted ahead of CORS and the rate limiter: platform health probes come
// from no browser origin and must never be throttled.
app.use('/health', healthRoutes);
app.use('/api/v1/health', healthRoutes);
app.use(
  cors({
    origin: process.env.CLIENT_URL || 'http://localhost:3000',
    credentials: true
  })
);
// Webhooks need the exact raw bytes to verify their signature, so they are
// mounted before the JSON body parser and do their own (raw) parsing.
app.use('/api/v1/webhooks', webhookRoutes);

app.use(express.json({ limit: '10kb' }));
app.use(cookieParser());
app.use(sanitizeInput);
app.use('/api', generalLimiter);

app.use('/api/v1/auth', authRoutes);
app.use('/api/v1/organizations', organizationRoutes);
app.use('/api/v1/invitations', invitationRoutes);
app.use('/api/v1/users', userManagementRoutes);
app.use('/api/v1/cohorts', cohortRoutes);
app.use('/api/v1/modules', moduleRoutes);
app.use('/api/v1/lectures', lectureRoutes);
app.use('/api/v1/enrollments', enrollmentRoutes);
app.use('/api/v1/assignments', assignmentRoutes);
app.use('/api/v1/submissions', submissionRoutes);
app.use('/api/v1/questions', questionRoutes);

app.use(notFoundHandler);
app.use(globalErrorHandler);

export default app;
