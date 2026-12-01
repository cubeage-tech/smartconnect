import request from 'supertest';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../app';
import { ensureSharedWorkspace } from '../lib/sharedWorkspace';
import { MAX_OTP_ATTEMPTS } from '../lib/otp';
import { prisma } from '../lib/prisma';
import { uniqueEmail, uniqueUsername } from './helpers';

/**
 * The sign-up code allows MAX_OTP_ATTEMPTS guesses — also when the guesses
 * arrive at the same time. Before the fix every concurrent request was judged
 * against the same stale attempt count, so a burst of N parallel wrong guesses
 * got N tries at the 6-digit code instead of 3.
 */
vi.mock('../utils/mailer', () => ({
  sendOtpEmail: vi.fn().mockResolvedValue(undefined),
  sendResetPasswordEmail: vi.fn().mockResolvedValue(undefined),
  sendInviteEmail: vi.fn().mockResolvedValue(undefined),
}));

import { sendOtpEmail } from '../utils/mailer';

const mockedSendOtpEmail = vi.mocked(sendOtpEmail);

beforeAll(async () => {
  await ensureSharedWorkspace();
});
beforeEach(() => mockedSendOtpEmail.mockClear());

/** Requests a sign-up code for a fresh address and returns it (the mailer mock captures it). */
const requestCode = async () => {
  const email = uniqueEmail();
  const res = await request(app).post('/api/auth/signup-request').send({ username: uniqueUsername(), email, password: 'Password123!' });
  expect(res.status).toBe(200);
  return { email, code: mockedSendOtpEmail.mock.calls[0][1] as string };
};
/** Six-digit codes that are all different from `code`. */
const wrongCodes = (code: string, count: number) =>
  Array.from({ length: count }, (_, i) => String((Number(code) + 1 + i) % 1_000_000).padStart(6, '0'));
const verify = (email: string, code: string) => request(app).post('/api/auth/verify-otp').send({ email, code });

describe('sign-up code attempt cap', () => {
  it('a burst of parallel wrong guesses gets no more than the allowed number of tries', async () => {
    const { email, code } = await requestCode();
    const results = await Promise.all(wrongCodes(code, 12).map((guess) => verify(email, guess)));
    const judged = results.filter((r) => r.status === 400 && /Incorrect code/.test(r.body.error));
    // Refused: no tries left (429), or the code was already used up and removed.
    const refused = results.filter((r) => r.status === 429 || (r.status === 400 && /No pending verification/.test(r.body.error)));
    // At most MAX_OTP_ATTEMPTS - 1 "incorrect, N remaining" answers; the attempt that uses up the
    // last try and every guess after it are refused.
    expect(judged.length).toBeLessThanOrEqual(MAX_OTP_ATTEMPTS - 1);
    expect(judged.length + refused.length).toBe(12);
    // The code is gone: even the right one no longer works.
    expect((await verify(email, code)).status).toBe(400);
  });

  it('one at a time: wrong, wrong, then the right code still signs up (the third try is allowed)', async () => {
    const { email, code } = await requestCode();
    const [first, second] = wrongCodes(code, 2);
    expect((await verify(email, first)).body.error).toMatch(/2 attempt\(s\) remaining/);
    expect((await verify(email, second)).body.error).toMatch(/1 attempt\(s\) remaining/);
    const signedUp = await verify(email, code);
    expect(signedUp.status).toBe(201);
    expect(signedUp.body.token).toBeTruthy();
  });

  it('three wrong tries use up the code', async () => {
    const { email, code } = await requestCode();
    const guesses = wrongCodes(code, 3);
    expect((await verify(email, guesses[0])).status).toBe(400);
    expect((await verify(email, guesses[1])).status).toBe(400);
    expect((await verify(email, guesses[2])).status).toBe(429);
    expect((await verify(email, code)).status).toBe(400);
  });

  it('a code that could not be e-mailed is not left pending (and one that was sent is saved first)', async () => {
    const email = uniqueEmail();
    mockedSendOtpEmail.mockRejectedValueOnce(new Error('email delivery failed'));
    const failed = await request(app).post('/api/auth/signup-request').send({ username: uniqueUsername(), email, password: 'Password123!' });
    expect(failed.status).toBeGreaterThanOrEqual(400);
    expect(await prisma.oTPVerification.findUnique({ where: { email } })).toBeNull();

    // Delivered: the saved code is the one that was sent, and it works.
    mockedSendOtpEmail.mockClear();
    const { email: okEmail, code } = await requestCode();
    expect(await prisma.oTPVerification.findUnique({ where: { email: okEmail } })).not.toBeNull();
    expect((await verify(okEmail, code)).status).toBe(201);
  });
});
