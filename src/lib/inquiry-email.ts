import nodemailer from "nodemailer";

type InquiryEmailInput = {
  to: string;
  name?: string;
  question: string;
  answer: string;
  visibility: "public" | "private";
  publicUrl?: string;
};

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);
}

export async function sendInquiryResponseEmail(input: InquiryEmailInput): Promise<void> {
  const gmailUser = process.env.GMAIL_USER;
  const gmailPassword = process.env.GMAIL_APP_PASSWORD;
  if (gmailUser || gmailPassword) {
    if (!gmailUser || !gmailPassword) throw new Error("Gmail delivery needs both GMAIL_USER and GMAIL_APP_PASSWORD.");
    await sendGmailSmtpEmail(input, gmailUser, gmailPassword.replace(/\s/g, ""));
    return;
  }

  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.EMAIL_FROM;
  if (!apiKey || !from) {
    throw new Error("Email delivery is not configured. Set RESEND_API_KEY and EMAIL_FROM.");
  }

  const publicUrl = input.publicUrl;
  const subject = input.visibility === "public" ? "The Sheikh has answered your question" : "A private response from the Sheikh";
  const greeting = input.name ? `Dear ${input.name},` : "Assalamu alaykum,";
  const answerHtml = escapeHtml(input.answer).replace(/\n/g, "<br>");
  const answerText = input.answer;
  const publication = publicUrl
    ? `<p>You can read the published answer here: <a href="${escapeHtml(publicUrl)}">${escapeHtml(publicUrl)}</a></p>`
    : "";
  const publicationText = publicUrl ? `\n\nRead the published answer: ${publicUrl}` : "";

  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from,
      to: [input.to],
      subject,
      text: `${greeting}\n\n${answerText}${publicationText}\n\nYour question:\n${input.question}`,
      html: `<div style="font-family:Arial,sans-serif;line-height:1.7;color:#17372c;max-width:640px;margin:auto"><p>${escapeHtml(greeting)}</p><div style="white-space:normal">${answerHtml}</div>${publication}<hr style="border:0;border-top:1px solid #ddd;margin:24px 0"><p style="color:#66736c;font-size:13px"><strong>Your question</strong><br>${escapeHtml(input.question).replace(/\n/g, "<br>")}</p></div>`,
    }),
    cache: "no-store",
  });

  if (!response.ok) {
    const payload = await response.json().catch(() => null) as { message?: string } | null;
    throw new Error(payload?.message || `Email provider returned HTTP ${response.status}.`);
  }
}

export async function sendGmailSmtpEmail(
  input: InquiryEmailInput,
  username: string,
  appPassword: string,
  createTransport: typeof nodemailer.createTransport = nodemailer.createTransport,
): Promise<void> {
  const publicUrl = input.publicUrl;
  const greeting = input.name ? `Dear ${input.name},` : "Assalamu alaykum,";
  const answerHtml = escapeHtml(input.answer).replace(/\n/g, "<br>");
  const publication = publicUrl
    ? `<p>You can read the published answer here: <a href="${escapeHtml(publicUrl)}">${escapeHtml(publicUrl)}</a></p>`
    : "";
  const publicationText = publicUrl ? `\n\nRead the published answer: ${publicUrl}` : "";
  const transporter = createTransport({
    host: "smtp.gmail.com",
    port: 465,
    secure: true,
    auth: { user: username, pass: appPassword },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
  });
  try {
    const result = await transporter.sendMail({
      from: `Sheikh's Office <${username}>`,
      replyTo: username,
      to: input.to,
      subject: input.visibility === "public" ? "The Sheikh has answered your question" : "A private response from the Sheikh",
      text: `${greeting}\n\n${input.answer}${publicationText}\n\nYour question:\n${input.question}`,
      html: `<div style="font-family:Arial,sans-serif;line-height:1.7;color:#17372c;max-width:640px;margin:auto"><p>${escapeHtml(greeting)}</p><div>${answerHtml}</div>${publication}<hr style="border:0;border-top:1px solid #ddd;margin:24px 0"><p style="color:#66736c;font-size:13px"><strong>Your question</strong><br>${escapeHtml(input.question).replace(/\n/g, "<br>")}</p></div>`,
    });
    if (!result.accepted?.length) throw new Error("Gmail did not accept the recipient address.");
  } finally {
    transporter.close();
  }
}

export function publicFatwaUrl(slug: string, locale: string) {
  const configured = process.env.NEXT_PUBLIC_SITE_URL || (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : "https://muhammedferej.pro.et");
  const base = configured.startsWith("http") ? configured : `https://${configured}`;
  return new URL(`/${locale}/fatwas/${encodeURIComponent(slug)}`, base).toString();
}

