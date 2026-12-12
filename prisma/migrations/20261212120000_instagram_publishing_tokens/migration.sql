CREATE TABLE "InstagramPublishingToken" (
    "instagramAccountId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "encryptedToken" TEXT NOT NULL,
    CONSTRAINT "InstagramPublishingToken_pkey" PRIMARY KEY ("instagramAccountId")
);

CREATE UNIQUE INDEX "InstagramPublishingToken_tokenHash_key" ON "InstagramPublishingToken"("tokenHash");

ALTER TABLE "InstagramPublishingToken" ADD CONSTRAINT "InstagramPublishingToken_instagramAccountId_fkey"
    FOREIGN KEY ("instagramAccountId") REFERENCES "InstagramAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;
