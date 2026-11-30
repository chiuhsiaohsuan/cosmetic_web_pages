'use strict';
// Explicitly invoked by an approved dispatcher only. Importing this module never
// connects to SMTP or starts a loop. Tests inject an in-memory mailer.
function createMemberMailJobs({
  repository,
  emailCrypto,
  now = () => Date.now(),
  sendTimeoutMs = 10000,
}) {
  return {
    async deliverOne(jobId, mailer, verificationCode) {
      const ref = await repository.read.findMailJob(jobId);
      if (!ref) return { status: 'not_found' };
      const claimed = await repository.transaction(async (r) => {
        const user = await r.lockUser(ref.user_id);
        const challenge = ref.challenge_id
          ? await r.challenge(ref.user_id, ref.challenge_id)
          : null;
        const job = await r.mailJob(jobId);
        if (!job || job.status !== 'queued') return { status: job?.status || 'not_found' };
        if (
          job.kind === 'email_change_code' &&
          (!user ||
            user.is_deleted ||
            user.status === 'disabled' ||
            !challenge ||
            Number(user.auth_version) !== Number(challenge.auth_version) ||
            challenge.invalidated_at ||
            challenge.consumed_at ||
            new Date(challenge.expires_at).getTime() <= now())
        ) {
          await r.mailStatus(jobId, 'suppressed');
          return { status: 'suppressed' };
        }
        if (
          job.kind === 'email_change_code' &&
          (typeof verificationCode !== 'string' ||
            !/^\d{8}$/.test(verificationCode) ||
            !emailCrypto.matches(
              challenge.code_hmac,
              emailCrypto.mac(
                'email_change',
                challenge.id,
                ref.user_id,
                challenge.new_email_canonical,
                Number(challenge.auth_version),
                verificationCode,
              ),
            ))
        ) {
          await r.mailStatus(jobId, 'suppressed');
          return { status: 'suppressed' };
        }
        const payload = emailCrypto.open(job.id, job.payload_cipher);
        await r.mailStatus(jobId, 'processing');
        return { status: 'processing', kind: job.kind, payload };
      });
      if (!claimed.payload) return claimed;
      let status = 'sent';
      let timer;
      try {
        await Promise.race([
          mailer.sendMail({
            to: claimed.payload.to,
            subject:
              claimed.kind === 'email_change_code' ? '確認修改會員 Email' : '會員 Email 已變更通知',
            text:
              claimed.kind === 'email_change_code'
                ? `您的 Email 變更驗證碼為 ${verificationCode}，有效至 ${claimed.payload.expiresAt}。若非本人操作請忽略。`
                : `您的會員 Email 已於 ${claimed.payload.changedAt} 變更。若非本人操作，請立即聯絡客服。`,
          }),
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error('mail_delivery_timeout')), sendTimeoutMs);
          }),
        ]);
      } catch {
        status = 'uncertain';
      } finally {
        clearTimeout(timer);
      } // SMTP timeout can occur after acceptance; never auto resend.
      await repository.transaction(async (r) => {
        await r.lockUser(ref.user_id);
        const job = await r.mailJob(jobId);
        if (job.status === 'processing') await r.mailStatus(jobId, status);
      });
      return { status };
    },
  };
}
module.exports = { createMemberMailJobs };
