# Lemlio 1.7.0

For Windows, Mac with Apple Silicon and Mac with Intel.

## New

- **Double-click the PDF to go to its source.** Double-click any word and the editor opens the right file at that word and highlights it. It needs no Alt key any more, still works after restarting Lemlio, finds references in the `.bib` file, and tells you when a recompile is needed.
- **Smooth animations everywhere.** Screens, dialogs, menus, chat messages, buttons and folders move on soft springs. Every expand arrow now turns and opens its content smoothly. If animations are turned off in Windows or macOS, Lemlio follows that.
- **Update reminders.** Lemlio looks for a new release on GitHub shortly after it starts and every six hours, and shows a small card with **Update**, **Later** and **What's new**. Nothing is downloaded until you ask. Versions before 1.7.0 cannot show this card: use **Settings → About → Check for updates** there once.
- **Free up Dropbox space.** Settings → Backup → Storage shows which old backups can go and deletes them after you confirm, once or automatically. The 10 newest per project and one per day for the last 30 days are always kept. Automatic cleanup is off until you turn it on.

## Fixed

- **Mac: updating no longer breaks the Dropbox sign-in.** Each new version was locked out of the Keychain entry saved by the previous one, and you had to delete it by hand in Keychain Access. Lemlio now saves the sign-in in a way that keeps working after an update, and removes the old entry itself. After installing this version, press **Connect Dropbox** one last time.
- **Mac: the window buttons no longer cover the app.** Close, minimize and zoom now sit in a proper header with the project name, search, folder and settings, as on Windows.
- **Mac: "Check for updates" offers the right download again.**
- Backups of the same project are uploaded at most once every 10 minutes, so they fill Dropbox more slowly.
