const nodemailer = require('nodemailer');

const DEFAULT_FROM = 'Chefflow <contact@chefflowapp.net>';
const REPLY_TO = 'contact@chefflowapp.net';

function createTransport(smtp) {
  return nodemailer.createTransport({
    host: smtp.host,
    port: Number(smtp.port || 587),
    secure: Number(smtp.port) === 465,
    auth: {
      user: smtp.user,
      pass: smtp.pass,
    },
  });
}

function smtpFromSecrets(secrets) {
  return {
    host: String(secrets.host || '').trim(),
    port: 587,
    user: String(secrets.user || '').trim(),
    pass: String(secrets.pass || '').trim(),
    from: DEFAULT_FROM,
  };
}

async function sendMail(smtp, message) {
  const config = smtpFromSecrets(smtp);
  if (!config.host || !config.user || !config.pass) {
    throw new Error('SMTP settings are missing. Set SMTP_HOST, SMTP_USER and SMTP_PASS.');
  }
  const transporter = createTransport(config);
  return transporter.sendMail({
    from: config.from,
    replyTo: REPLY_TO,
    to: message.to,
    subject: message.subject,
    text: message.text,
    html: message.html,
  });
}

module.exports = {
  DEFAULT_FROM,
  sendMail,
  smtpFromSecrets,
};
