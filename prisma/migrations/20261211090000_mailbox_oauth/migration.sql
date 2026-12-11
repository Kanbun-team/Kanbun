-- OAuth2 for IMAP (v1.7): a mailbox can sign in at Google or Microsoft 365
-- instead of with a password. The refresh token is stored encrypted.
-- Existing mailboxes keep signing in with their password.

-- AlterTable
ALTER TABLE "BoardMailbox" ADD COLUMN "authType" TEXT NOT NULL DEFAULT 'password';
ALTER TABLE "BoardMailbox" ADD COLUMN "oauthTokenEnc" TEXT;
