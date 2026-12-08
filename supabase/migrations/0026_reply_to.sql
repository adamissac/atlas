-- Where the sender asked replies to go (their Reply-To header), when it isn't the From address. Additive only.
alter table email_messages add column if not exists reply_to_email text;
