import logging
import smtplib
from email.message import EmailMessage
from typing import Optional

from app.core.config import get_settings

logger = logging.getLogger(__name__)


class EmailService:
    """Gmail SMTP email delivery service for invitations, resets, and notifications."""

    def __init__(self) -> None:
        self.settings = get_settings()

    @property
    def is_configured(self) -> bool:
        return self.settings.smtp_configured

    def send_email(self, to_email: str, subject: str, html_body: str, text_body: str) -> bool:
        """Send an email via configured SMTP server. Returns True if delivered."""
        if not self.is_configured:
            logger.info("SMTP not configured; skipping email to %s (subject=%s)", to_email, subject)
            return False

        msg = EmailMessage()
        from_email = self.settings.SMTP_FROM_EMAIL or self.settings.SMTP_USER
        msg["Subject"] = subject
        msg["From"] = f"{self.settings.SMTP_FROM_NAME} <{from_email}>"
        msg["To"] = to_email
        msg.set_content(text_body)
        msg.add_alternative(html_body, subtype="html")

        try:
            with smtplib.SMTP(self.settings.SMTP_HOST, self.settings.SMTP_PORT, timeout=15) as server:
                if self.settings.SMTP_USE_TLS:
                    server.starttls()
                server.login(self.settings.SMTP_USER, self.settings.SMTP_APP_PASSWORD)
                server.send_message(msg)
            return True
        except Exception as exc:
            logger.exception("Failed to send SMTP email to %s: %s", to_email, exc)
            return False

    def send_invitation_email(
        self,
        *,
        to_email: str,
        organization_name: str,
        role_name: str,
        invite_url: str,
        inviter_name: Optional[str] = None,
    ) -> bool:
        inviter = inviter_name or "An administrator"
        subject = f"Invitation to join {organization_name} on DocuMind AI"
        text = (
            f"{inviter} has invited you to join {organization_name} on DocuMind AI as {role_name}.\n\n"
            f"Accept your invitation using this link:\n{invite_url}\n\n"
            f"This invitation link is single-use and expires automatically."
        )
        html = (
            f"<p><strong>{inviter}</strong> has invited you to join <strong>{organization_name}</strong> "
            f"on <strong>DocuMind AI</strong> as <strong>{role_name}</strong>.</p>"
            f"<p><a href='{invite_url}'>Accept Invitation</a></p>"
            f"<p>Or copy this link into your browser: <code>{invite_url}</code></p>"
            f"<p>This invitation is single-use and time-limited.</p>"
        )
        return self.send_email(to_email, subject, html, text)

    def send_password_reset_email(self, *, to_email: str, reset_url: str) -> bool:
        subject = "DocuMind AI - Password Reset Request"
        text = (
            "We received a request to reset your DocuMind AI password.\n\n"
            f"Reset your password using this link:\n{reset_url}\n\n"
            "If you did not request this, you can safely ignore this email."
        )
        html = (
            "<p>We received a request to reset your <strong>DocuMind AI</strong> password.</p>"
            f"<p><a href='{reset_url}'>Reset Password</a></p>"
            f"<p>Or copy this link into your browser: <code>{reset_url}</code></p>"
            "<p>This link is single-use and expires shortly.</p>"
        )
        return self.send_email(to_email, subject, html, text)

    def send_document_notification(
        self,
        *,
        to_email: str,
        organization_name: str,
        filename: str,
        status: str,
        detail: str = "",
    ) -> bool:
        subject = f"[{organization_name}] Document {status}: {filename}"
        text = f"Document: {filename}\nOrganization: {organization_name}\nStatus: {status}\n{detail}"
        html = (
            f"<p>Document <strong>{filename}</strong> in <strong>{organization_name}</strong> "
            f"reached status: <strong>{status}</strong>.</p>"
            + (f"<p>{detail}</p>" if detail else "")
        )
        return self.send_email(to_email, subject, html, text)


email_service = EmailService()
