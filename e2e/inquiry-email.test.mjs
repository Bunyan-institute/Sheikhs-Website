import test from 'node:test';
import assert from 'node:assert/strict';
import { publicFatwaUrl, sendGmailSmtpEmail, sendInquiryResponseEmail } from '../src/lib/inquiry-email.ts';

const originalFetch = globalThis.fetch;
const originalApiKey = process.env.RESEND_API_KEY;
const originalFrom = process.env.EMAIL_FROM;
const originalGmailUser = process.env.GMAIL_USER;
const originalGmailPassword = process.env.GMAIL_APP_PASSWORD;

test.after(() => {
  globalThis.fetch = originalFetch;
  if (originalApiKey === undefined) delete process.env.RESEND_API_KEY;
  else process.env.RESEND_API_KEY = originalApiKey;
  if (originalFrom === undefined) delete process.env.EMAIL_FROM;
  else process.env.EMAIL_FROM = originalFrom;
  if (originalGmailUser === undefined) delete process.env.GMAIL_USER;
  else process.env.GMAIL_USER = originalGmailUser;
  if (originalGmailPassword === undefined) delete process.env.GMAIL_APP_PASSWORD;
  else process.env.GMAIL_APP_PASSWORD = originalGmailPassword;
});

test('private inquiry email contains the private answer without a public link', async () => {
  process.env.RESEND_API_KEY = 'test-key';
  process.env.EMAIL_FROM = 'Sheikh Office <test@example.com>';
  delete process.env.GMAIL_USER;
  delete process.env.GMAIL_APP_PASSWORD;
  let sent;
  globalThis.fetch = async (_url, options) => {
    sent = JSON.parse(options.body);
    return new Response(JSON.stringify({ id: 'mail_test' }), { status: 200 });
  };
  await sendInquiryResponseEmail({ to: 'asker@example.com', name: 'Amina', question: 'Private question', answer: 'A private answer', visibility: 'private' });
  assert.deepEqual(sent.to, ['asker@example.com']);
  assert.match(sent.text, /A private answer/);
  assert.doesNotMatch(sent.text, /published answer|https:\/\//i);
});

test('public inquiry email sends a page link and escapes question content in HTML', async () => {
  process.env.RESEND_API_KEY = 'test-key';
  process.env.EMAIL_FROM = 'Sheikh Office <test@example.com>';
  delete process.env.GMAIL_USER;
  delete process.env.GMAIL_APP_PASSWORD;
  let sent;
  globalThis.fetch = async (_url, options) => {
    sent = JSON.parse(options.body);
    return new Response(JSON.stringify({ id: 'mail_test' }), { status: 200 });
  };
  await sendInquiryResponseEmail({ to: 'asker@example.com', question: '<script>bad()</script>', answer: 'Public answer', visibility: 'public', publicUrl: 'https://example.com/en/fatwas/answer' });
  assert.match(sent.text, /https:\/\/example.com\/en\/fatwas\/answer/);
  assert.match(sent.html, /&lt;script&gt;bad\(\)&lt;\/script&gt;/);
  assert.doesNotMatch(sent.html, /<script>/);
});

test('email failures are surfaced and public links use the configured site origin', async () => {
  process.env.RESEND_API_KEY = 'test-key';
  process.env.EMAIL_FROM = 'Sheikh Office <test@example.com>';
  delete process.env.GMAIL_USER;
  delete process.env.GMAIL_APP_PASSWORD;
  process.env.NEXT_PUBLIC_SITE_URL = 'https://site.example';
  assert.equal(publicFatwaUrl('answer-one', 'ar'), 'https://site.example/ar/fatwas/answer-one');
  globalThis.fetch = async () => new Response(JSON.stringify({ message: 'sender is not verified' }), { status: 403 });
  await assert.rejects(sendInquiryResponseEmail({ to: 'asker@example.com', question: 'Question', answer: 'Answer', visibility: 'private' }), /sender is not verified/);
});

test('response delivery fails clearly if the provider is not configured', async () => {
  delete process.env.RESEND_API_KEY;
  delete process.env.EMAIL_FROM;
  delete process.env.GMAIL_USER;
  delete process.env.GMAIL_APP_PASSWORD;
  await assert.rejects(sendInquiryResponseEmail({ to: 'asker@example.com', question: 'Question', answer: 'Answer', visibility: 'private' }), /RESEND_API_KEY and EMAIL_FROM/);
});

test('Gmail SMTP uses the provided Gmail identity and awaits a secure send', async () => {
  let options;
  let message;
  let closed = false;
  await sendGmailSmtpEmail(
    { to: 'asker@example.com', question: 'Question', answer: 'Answer', visibility: 'private' },
    'fuadtesfaye24@gmail.com',
    'test-app-password',
    (transportOptions) => {
      options = transportOptions;
      return {
        async sendMail(mail) { message = mail; return { accepted: ['asker@example.com'] }; },
        close() { closed = true; },
      };
    },
  );
  assert.equal(options.host, 'smtp.gmail.com');
  assert.equal(options.port, 465);
  assert.equal(options.secure, true);
  assert.equal(options.auth.user, 'fuadtesfaye24@gmail.com');
  assert.equal(message.from, "Sheikh's Office <fuadtesfaye24@gmail.com>");
  assert.equal(message.replyTo, 'fuadtesfaye24@gmail.com');
  assert.equal(message.to, 'asker@example.com');
  assert.equal(closed, true);
});
