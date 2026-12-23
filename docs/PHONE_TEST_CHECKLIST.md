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

## G. Location (Sprint 3)
Setup: on dev, set the store location to the spot you will test from, for example `npm run dev:store-geo -- --lat <lat> --lng <lng> --radius 150`. Read coordinates from your phone's maps app while standing there. Re-run it with the shop's coordinates when you move to the shop. Create a STAFF user with `npm run dev:user` if you have not.

1. **Inside the shop (or your test spot):** open the installed app. You see "Checking your location…", then the full name grid including staff. Tap the STAFF name, enter the PIN: signs in. Under the keypad you see the line about your location being recorded.
2. **Parking lot or just outside the radius:** only Manager and Owner names are shown, with "You are not at the shop". Walk in and tap Try again: staff names appear.
3. **At home:** staff are blocked; a MANAGER still signs in (6 dots) with location on or off.
4. **Permission denied:** turn location off for the app (or tap Don't Allow). The "Location is turned off" panel shows. Follow the steps shown for your phone, turn it on, tap Try again. Check that the steps match your real Settings screens and write down any wording that is wrong.
5. **Precise Location off (iPhone) or approximate only (Android):** expect "We couldn't get an exact location. Step near the door or a window and tap Try again." Turn precise location on and retry.
6. **Inside the walk-in freezer:** opening the app cold there should block (no GPS signal). A session already signed in at the door keeps working.
7. **iPhone installed app:** close and reopen it from the Home Screen. Does it ask for location again each launch? Is the Settings entry named "Yummy Inventory" or only "Safari Websites"?
8. **Location Services off entirely:** expect the unavailable or turned-off message, not a crash.
9. **Spanish:** switch to Español and read every location message once.
10. **Store not set:** run `npm run dev:store-geo` with no arguments to see the setting; clearing is not supported, so use a fresh `npm run db:reset:dev` to see "The shop location is not set yet".
11. **Log check (computer):** after the tests, the blocked attempts show reasons like GEO_OUTSIDE, GEO_DENIED, GEO_POOR_ACCURACY in `AuthAttempt` on dev.

## H. Admin, Review mode and people (Sprint 4)
Run on Preview (dev data). Sign in as the OWNER on the installed app. Have a second person with you for items 1 and 2.

1. **Review mode, two people on one phone:** Admin, Review products. Hold the phone between you and review five products. Check that every button is easy to hit with a thumb, nothing needs hovering, and the reason box reads in plain words.
2. **Resume:** close the app mid-review and reopen it: Review products lands on the first product you have not cleared. The progress line ("N left · Location") goes down as you tap Looks good.
3. **Looks good with missing details:** try it on a product with no supplier: it should say in plain words what is missing and not clear the product. Fill it in and try again.
4. **Target in buy units:** on a product, set the buying unit to "case", the counting unit to "bag", how many in one to 24 and the target to 2. The line under it should read "2 cases = 48 bags". Save, reopen: still 2.
5. **Long review:** leave a product open and keep editing for more than 30 minutes with a pause or two. You should not be signed out while you are typing. Then leave the phone alone for 30 minutes: it should ask you to sign in.
6. **Products:** search for a product, add one, move one to another location, move one up and down inside its location, and turn one off. Turned-off products stay in the list under "Inactive".
7. **Locations and suppliers:** add, rename, reorder. A location with products in use will not switch off; a supplier that products buy from will not switch off.
8. **People, as OWNER:** add a Manager (6 digits) and a Staff (4 digits). Change the Staff to Manager: it must ask for a new 6-digit PIN. Set a PIN, unlock a locked person, reset phones.
9. **People, as MANAGER:** sign in as the Manager. You should see Staff only to manage, and Owners shown greyed out with "Only an Owner can change this person". Adding a person offers Staff only.
10. **Change my PIN:** from the header link "Change PIN", change your own PIN as OWNER, Manager and Staff. A wrong current PIN is refused; five wrong ones lock you for 15 minutes.
11. **Store location screen (stand in the shop):** Settings, Store location, Use my current location. It should show the accuracy. Try it indoors at the back of the shop: if it says it is not exact enough, step toward a window and retry. Save, then check a Staff login still works inside and is blocked outside.
12. **Denied location:** turn location off for the app and tap the button: the message and the iPhone/Android steps appear.
13. **QR sheet:** Settings, Staff setup sheet. On Preview it must show the red "not the live app" box and no Print button. (On the live site it shows Print; print one and scan it with a second phone: it opens the install page.)
14. **Spanish:** switch to Español and read Admin, Review, People and Settings once. Note any wording that is wrong or cut off.

## F. Report back
- iOS version, phone model, Android version and browser.
- Anything that looked cut off under the notch or home bar, hard to tap, or untranslated.
- Whether the Android install needed a service worker.
