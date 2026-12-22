# Real-phone test checklist (Sprint 2)

Run on a **Vercel Preview** (HTTPS, Deployment Protection off for Previews, reads the dev database). Create a throwaway STAFF user (4-digit PIN) and a MANAGER user (6-digit PIN) on dev with `npm run dev:user` (see docs/ENVIRONMENTS.md). Reset a phone with `npm run dev:user -- --reset-device "<name>"`. Test the iPhone and an Android phone separately. Note any step that fails and what the screen showed.

## A. Install (iPhone, Safari)
1. Open the Preview URL in Safari. Tap a STAFF name, enter the PIN. Expect the "Add to Home Screen" notice, not a login.
2. Open `/install`. Check the iPhone tab is selected and the steps read clearly in English, then Spanish.
3. Share, Add to Home Screen, leave "Open as Web App" on, Add. Check the icon (white Y on orange) and the name "Inventory".
4. Open from the Home Screen: it opens full screen with no Safari bars.

## B. Install (Android, Chrome)
1. Open the URL in Chrome. `/install` shows the Android tab; "Install now" appears (or use the Chrome menu, Install app).
2. Open the installed app: full screen, correct icon and name.
3. **Service worker:** note whether Chrome offered a real install and whether the app opened offline-capable. Report this; do not assume one is needed.

## C. Login
1. In the installed app, tap the STAFF name. Keypad shows 4 dots. Enter the right PIN: signs in, lands on Home with your name, role, nav, language switch, Sign out.
2. Keypad feel: tap targets comfortable, dots fill, wrong PIN shakes and shows attempts left.
3. 5 wrong PINs: lock message with countdown. The right PIN during the lock is still refused.
4. MANAGER: sign in from a normal browser tab (6 dots). Works without installing.

## D. Devices
1. STAFF already signed in on phone 1. Install and try the same user on phone 2 (or Android). Expect "set up on another phone. Ask a manager."
2. After a manager reset (`npm run dev:user -- --reset-device "<name>"`), phone 2 can sign in and phone 1 is signed out.

## E. Session and language
1. Close and reopen the installed app: still signed in (same day).
2. Switch to Español: every screen changes; sign out and in: language stays.
3. Sign out: returns to login. Sign back in: same phone is accepted (device kept).
4. Next morning after 4:00 AM store time: STAFF session is expired and asks for the PIN.

## F. Report back
- iOS version, phone model, Android version and browser.
- Anything that looked cut off under the notch or home bar, hard to tap, or untranslated.
- Whether the Android install needed a service worker.
