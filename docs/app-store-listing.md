# App Store Listing — Shuttler

Paste-ready App Store Connect text. Keep this file updated with each release so the listing lives next to the code. Character limits are Apple's; counts were checked when written.

---

## What's New in This Version — 1.2.1

Covers everything since 1.2.0 (iOS build 76). Android-only fixes (stop pins, notification permission, sign-in bounce) are left out of the Apple notes.

```
What's new in 1.2.1

For riders and parents
• New here? A short tour shows you around on your first sign-in. Replay it anytime from Menu → Show me around
• Tap a stop to zoom in on it; the map zooms back out when you close the card
• Your bus is now the one actually heading your way, not one that has stopped updating
• With location off, the map no longer keeps loading, and the location reminder clears once you turn it on
• Parents: removing or re-adding a child updates the map right away, and you can pick a child straight from a stop card

For drivers and admins
• New admins get a step-by-step guide to add their first stops, route, and driver
• Drivers get a quick tour of going online and following their route
• Buses left online after the app closed are now cleared automatically
• Smoother live bus updates that use less data

Security
• Accounts that sign in with email and password now need a verified email address

Plus bug fixes and performance improvements.
```

---

## Previous: What's New in 1.2.0

Covers everything since 1.1.6 (1.1.7 was never released).

```
What's new in 1.2.0

For riders
• Choose which routes you follow: the map shows only those routes' buses, stops, and lines
• Stops and route lines now use each route's color, so you can tell routes apart at a glance
• Stops on routes that aren't running right now are marked, with the time service starts again
• Pickup requests go only to buses on the route you picked, and you'll be told if no bus can serve it yet
• Buses that overlap on the map are grouped with a count instead of piling up
• Live buses recover on their own if updates stall, without restarting the app
• Have an organization code? Enter it on the first screen to find your school or shuttle

For drivers and admins
• Drivers choose their route when going online, and can only go online during that route's hours
• Routes can run 24 hours
• A new chime plays for new stop requests
• Admins can lock riders to specific routes, and are warned about stops that aren't on any route
• Deleting a route now warns you about the stops and drivers it affects
• Choose whether your organization is listed publicly, or share a private code instead
• K-12 organizations now approve every new member

Plus bug fixes and performance improvements.
```

---

## Previous: What's New in 1.1.6

```
What's new in 1.1.6

For riders
• Smoother live buses: shuttles now glide along the road instead of jumping between updates
• Routes are drawn along the actual streets on the map
• New Routes tab: see each route on a map, its stops in order, and where the bus is right now
• Tap any stop to see which routes serve it, how far away the next bus is, and request a pickup
• Bus cards now show the route, the next stops, and today's hours
• The map zooms in when your bus is almost at your stop

For drivers and admins
• Redesigned dashboard with live status for every driver: breaks, seats, riders waiting, and shift history
• Simpler Org Setup: rename and move stops, build routes on a map, and changes save instantly
• Give each route its own color on the map
• Menus organized into clear sections
• More reliable weekly AI insights

Plus bug fixes and performance improvements.
```

---

## Promotional Text (170 max)

Can be changed any time without a new build.

```
Track your shuttle live, see every route on the map, and request a pickup at any stop. Now with smoother buses and a brand-new Routes tab.
```

## Subtitle (30 max)

```
Live campus shuttle tracking
```

## Keywords (100 max, comma-separated, no spaces)

Apple already indexes the app name, subtitle, and category, so these don't repeat "Shuttler" or words from the subtitle.

```
bus tracker,university,college,transit,stop request,school bus,route,ETA,driver,on demand,ride,map
```

---

## Description (4000 max)

```
Shuttler shows you exactly where your shuttle is, right now, and lets you request a pickup at your stop with one tap.

Shuttler is used by universities, schools, and organizations to run their shuttle service. Sign in through yours with your school email, SSO, Apple, Google, or phone number.

FOR RIDERS
• Live map: watch every shuttle move along its route in real time
• Request a pickup: tap a stop, see how far away the next bus is, and let the driver know you're waiting
• Know when to head out: get a notification when your bus is on the way, and the map zooms in as it arrives
• Routes tab: each route drawn on a map, with its stops in order and where the bus is right now
• Bus details: route, driver, next stops, seats available, and today's hours at a glance
• Service alerts for delays, detours, and schedule changes
• Ride history and accessibility settings for text size and motion

FOR PARENTS (K-12)
• Link your child's profile and follow their shuttle live
• Get notified when the bus is approaching their stop

FOR DRIVERS
• Start and end shifts with one tap; your location is shared only while you're on shift
• See riders waiting at each stop on your route
• Log boardings, take breaks, and update seat availability

FOR ADMINISTRATORS
• Live dashboard: who's driving, where riders are waiting, and today's numbers
• Driver details: shift history, breaks, boardings, and requests completed
• Org Setup: add stops on a map, build routes, set hours, and pick route colors; changes go live instantly
• Manage drivers, admins, and riders, and invite people to join
• Analytics, weekly AI-written insights, and CSV data export
• AI assistant for questions about your operation
• Single sign-on (SAML) for university and enterprise accounts

PRIVACY
Rider location is only used while the app is open, to show nearby stops and help you request a pickup. Drivers' location is shared only during an active shift. We never sell your data.

Shuttler requires an account with a participating organization. Check whether yours is on Shuttler at shuttler.net. Riders never pay: your school or organization covers the service, and there are no in-app purchases. If yours isn't on Shuttler yet, you can let us know there too.

Privacy Policy: https://shuttler.net/privacy
Terms of Use: https://shuttler.net/terms
Support: support@shuttler.net
```

---

## Other fields (unchanged unless noted)

- **Categories:** Travel (primary), Business (secondary)
- **Copyright:** © 2026 Tebet LLC
- **Support URL:** https://shuttler.net/support
- **Marketing URL:** https://shuttler.net
- **Privacy Policy URL:** https://shuttler.net/privacy
- **Reviewer notes:** see `docs/app-store-reviewer-notes.md`

## Screenshots

The map, Routes tab, bus card, and admin dashboard all look different in 1.1.6, so the current screenshots are out of date. Retake them from the demo org (`demo-appstore`) at 6.9" (1320×2868) once 1.1.6 is installed. Suggested set:

1. Rider map with a live bus on its road-drawn route
2. Bus card (route, next stops, ETA)
3. Routes tab (route map + stop timeline)
4. Stop card with "Request pickup here"
5. Admin dashboard driver card, expanded
6. Org Setup → Stops (map + stop list)
