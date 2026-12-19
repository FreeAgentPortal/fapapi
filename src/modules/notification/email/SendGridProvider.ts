// modules/notification/email/SendGridProvider.ts
import sgMail from '@sendgrid/mail';
import { EmailPayload, EmailProvider } from './EmailProvider';
import { ErrorUtil } from '../../../middleware/ErrorUtil';

export class SendGridProvider implements EmailProvider {
  constructor() {
    // NotificationService initializes providers after the server loads its environment.
    sgMail.setApiKey(process.env.SEND_GRID_API_KEY || '');
  }

  async sendEmail({ to, subject, html, text, from, data, templateId }: EmailPayload): Promise<void> {
    if (templateId) {
      await sgMail.send({
        to,
        from: from || 'noreply@thefreeagentportal.com',
        subject,
        templateId,
        dynamicTemplateData: data,
      });
    } else if (html) {
      await sgMail.send({
        to,
        from: from || 'noreply@thefreeagentportal.com',
        subject,
        html,
        text,
      });
    } else {
      throw new ErrorUtil('Either html or templateId must be provided for sending email.', 400);
    }
  }
}
