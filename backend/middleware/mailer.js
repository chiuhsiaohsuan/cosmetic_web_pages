// The isolated HTTPS launcher must never initialize SMTP or accept a send.
if (process.env.MAIL_DISABLED === 'true') {
    module.exports = { sendMail(_options, callback) {
        const error = new Error('Email is disabled in this isolated environment');
        if (typeof callback === 'function') { callback(error); return; }
        return Promise.reject(error);
    }};
} else if (process.env.UAT_RUN_MODE === 'uat-local' || process.env.MAIL_PORT === '1026') {
    // UAT only: the Mailpit sink behind the UAT launcher. Fixed loopback target, approved recipients only.
    if (process.env.UAT_RUN_MODE !== 'uat-local') throw Error('UAT mail sink requires the UAT launcher (UAT_RUN_MODE=uat-local)');
    module.exports = require('../uat/uat-mailer.cjs').createUatMailer({ env: process.env });
} else {
const nodemailer = require('nodemailer');

const transporter = nodemailer.createTransport({
    host: process.env.MAIL_HOST,
    port: Number(process.env.MAIL_PORT),
    secure: false,
    auth: {
        user: process.env.MAIL_USER,
        pass: process.env.MAIL_PASS
    }
});

module.exports = transporter;
}
