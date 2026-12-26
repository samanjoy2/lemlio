# Lemlio 1.6.10

- **Mac: updating no longer breaks the Dropbox sign-in.** Each new version was locked out of the Keychain entry saved by the previous one, and you had to delete it by hand in Keychain Access. Lemlio now saves the sign-in in a way that keeps working after an update, and removes the old entry itself. After installing this version, press **Connect Dropbox** one last time.
- **Mac: the window buttons no longer cover the app.** Close, minimize and zoom now sit in a proper header with the project name, search, folder and settings, as on Windows.
- **Free up Dropbox space.** Settings → Backup → Storage shows which old backups can go and deletes them after you confirm, once or automatically. The 10 newest per project and one per day for the last 30 days are always kept. Automatic cleanup is off until you turn it on.
- Backups of the same project are uploaded at most once every 10 minutes, so they fill Dropbox more slowly.
