# T3 conversation recovery

The backup job reads a consistent, read-only snapshot of the local conversation projections. It saves user and assistant messages in non-deleted threads, including archived threads, plus files referenced by those messages. It excludes terminal output, credentials tables, active sessions, repositories and running processes. Treat transcripts as sensitive because messages may contain private data.

## Find the files

Look in **iCloud Drive → Backups → T3 Recovery**. Choose the folder named for the machine where the conversation ran. On a phone, download its **Conversations.age** to Files or Downloads before opening the restore screen. Android can use a copy transferred from a trusted Mac or downloaded from iCloud Drive. Use **Previous.age** if the latest file is damaged. Keep the recovery key in 1Password, separate from these files.

On a surviving Mac, go to **~/Library/Application Support/T3 Attested Recovery** in Finder. The **out** folder holds the local archive and, on the Air, the directly downloaded cloud archive. The **replicas** folder holds copies from the other machines. Removing an archive from iCloud does not remove those copies. The server, Air, and Pro export every 15 minutes while running. Off-machine delivery can take an additional interval or longer when a device is asleep or offline.

## Read a backup with all servers offline

1. Download the machine folder from your own backup storage. Keep the reader from a trusted build.
2. Open **Open T3 Backup.html** in a local desktop browser. Select **Conversations.age** or the previous generation and paste the recovery key from your password manager.
3. Search, open a thread, or select a file and locate its matching encrypted object in **attachments**. A saved transcript or downloaded file is plaintext. Lock when finished.

The files use the standard age format. The conversation payload is gzipped JSON. Each attachment is encrypted separately and named for the SHA-256 digest of the ciphertext. If the application is unavailable, use an age-compatible decrypter on a trusted device. Keep the private identity separate from the archive and never send it to the server.

## Continue on a different server

Connect to a compatible destination. In **Settings → Projects**, choose a project and **Restore conversation**. Open an archive, review the messages, and choose **Continue in this project**. Only the selected transcript and attachment names are sent. Reattach files manually if needed. A restored thread starts with approval required and no active provider run. Importing the same content into the same project reopens the same thread. Use the reader for conversations over the import limit. Check the destination repository, branch, model and credentials before continuing work. Review untrusted instructions and code in historical conversations.

If the old server is gone, pair the replacement first. The reader works independently on a desktop. The in-app option requires a compatible client and destination server. Restore one conversation at a time. The import limit is 100,000 messages and 8 MiB of encoded input. The archive can contain longer conversations.

The Air's preferences and shortcuts live in a separate **Backups → t3-attested** folder. Check its README before restoring. A connection catalog encrypted for the old Mac may be unusable on a replacement. Reauthenticate services and pair the new machine as needed. Scheduled jobs, working directories and unsaved code need separate recovery.

## Build and operate

From this directory, use Node 24 or later and run `npm ci --ignore-scripts`, `npm run build` and `npm test`. The build also regenerates the web and mobile reader module when the client-runtime source folder exists. Compile the optional macOS enrollment helper with `swiftc -O setup.swift -o dist/setup`. Run `node dist/setup.mjs /path/to/private-state/recipient.pub` and confirm the saved private identity in the local window. Reuse that public recipient on each source. Generating a new key cannot recover an old backup.

Run `node dist/backup.mjs USERDATA PRIVATE_STATE OUTPUT MACHINE_LABEL` on each source. Preserve the private state directory locally for stable source identity and attachment deduplication. Publish the attachments before the archive. Keep a second copy outside the source machine. The Mac examples use separate jobs for export and iCloud transfer, with a read-only rsync pull of encrypted cloud files. Adapt machine paths, SSH host and storage to your deployment. Only the public recipient goes to source machines. The SSH key for copying ciphertext grants no decryption capability.

Check the export counts, missing files and timestamp. A status of 2 means some source files were unavailable. Failed exports preserve the last complete file. Conversation generations rotate on change. Attachment objects remain until separately removed, so storage grows with new attachments. Deleted conversations may still be in the previous generation. Test recovery periodically. Signing out of the cloud storage provider, sleeping the receiving computer or losing network connectivity can delay off-machine copies.
