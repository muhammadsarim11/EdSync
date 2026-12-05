import { describe, it, expect } from 'vitest';
import { shouldRunWorkerInApi } from '../workers/emailWorker.js';

describe('shouldRunWorkerInApi', () => {
  it('is off unless RUN_EMAIL_WORKER is "true"', () => {
    expect(shouldRunWorkerInApi({})).toBe(false);
    expect(shouldRunWorkerInApi({ RUN_EMAIL_WORKER: 'false' })).toBe(false);
    expect(shouldRunWorkerInApi({ RUN_EMAIL_WORKER: 'true' })).toBe(true);
    expect(shouldRunWorkerInApi({ RUN_EMAIL_WORKER: 'TRUE' })).toBe(true);
  });
});

describe('recording webhook URL', async () => {
  const { recordingWebhookUrl, buildRecordingUploadParams, signUploadParams } =
    await import('../config/cloudinary.js');
  const config = { cloudName: 'c', apiKey: 'k', apiSecret: 's' };

  it('prefers PUBLIC_API_URL, falls back to RENDER_EXTERNAL_URL, else none', () => {
    expect(recordingWebhookUrl({ PUBLIC_API_URL: 'https://api.x.com/' })).toBe(
      'https://api.x.com/api/v1/webhooks/cloudinary'
    );
    expect(recordingWebhookUrl({ RENDER_EXTERNAL_URL: 'https://a.onrender.com' })).toBe(
      'https://a.onrender.com/api/v1/webhooks/cloudinary'
    );
    expect(recordingWebhookUrl({})).toBeNull();
  });

  it('signs notification_url when present', () => {
    const args = { organizationId: 'a'.repeat(24), lectureId: 'b'.repeat(24), config, now: 1000 };
    const withUrl = buildRecordingUploadParams({
      ...args,
      notificationUrl: 'https://h/api/v1/webhooks/cloudinary'
    });
    const { uploadUrl, apiKey, signature, ...signed } = withUrl;
    expect(signed.notification_url).toBe('https://h/api/v1/webhooks/cloudinary');
    expect(signature).toBe(signUploadParams(signed, 's'));
    expect(uploadUrl && apiKey).toBeTruthy();
    expect(buildRecordingUploadParams({ ...args, notificationUrl: null }).notification_url).toBeUndefined();
  });
});
