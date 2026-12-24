# Smart Parking Management System — Architecture, Logic & Status Report

> **Purpose:** এই ডকুমেন্টটি প্রজেক্টের সম্পূর্ণ আর্কিটেকচার, শেয়ার্ড ড্যাশবোর্ড ডিজাইন, বিজনেস লজিক, সম্পন্ন কাজ ও বাকি থাকা কাজের তালিকা একসাথে তুলে ধরে — যাতে টিমের যেকোনো সদস্য বা নতুন ডেভেলপার/AI সহজেই পুরো কোডবেজ বুঝতে পারে।
>
> **Last Updated:** 2026-12-05  
> **Frontend Path:** `apps/frontend/` (Angular 18 Standalone Components + Signals + NG-ZORRO + Tailwind/SCSS)  
> **Build Command:** `cd apps/frontend && npx ng build --configuration=development`

---

## 1. Project Folder Structure

```text
Smart Parking Management/
├── apps/frontend/src/app/
│   ├── app.routes.ts                          # Central routing
│   ├── core/
│   │   ├── auth/                              # Auth helpers
│   │   ├── guards/                            # Route guards
│   │   ├── interceptors/                      # HTTP interceptors
│   │   ├── layouts/main-layout/               # Shared sidebar + header shell
│   │   └── services/
│   │       ├── parking-slot.service.ts        # Central Floor, Zone, Slot & Allocation engine
│   │       ├── registration.service.ts        # Registrations, Subscriptions, Recent Activities
│   │       ├── role.service.ts                # Active role state (super-admin | owner | manager | guard)
│   │       ├── owner.service.ts               # Owners, Managers & Guards data
│   │       ├── package-pricing.service.ts     # Package & vehicle pricing
│   │       ├── refund-request.service.ts      # Refund requests
│   │       └── notification.service.ts        # Notifications
│   ├── features/
│   │   ├── super-admin/
│   │   │   ├── dashboard/                     # ★ UNIFIED SHARED DASHBOARD (all 4 roles)
│   │   │   ├── parking-area/                  # ★ Visual Multi-Floor / Zone / Slot Grid & Modals
│   │   │   ├── entry-exit/                    # Wrapper/route for Entry-Exit
│   │   │   ├── owners-management/
│   │   │   ├── manager-management/
│   │   │   ├── security/
│   │   │   ├── packages/
│   │   │   ├── member-subscription/
│   │   │   ├── payment-history/               # Standalone Payment History page (placeholder)
│   │   │   ├── records/
│   │   │   ├── reports-analytics/
│   │   │   └── settings/
│   │   ├── guard/
│   │   │   ├── entry-exit/                    # ★ Live Check-In / Check-Out Terminal & Invoices
│   │   │   └── slot-status/
│   │   ├── registration/                      # 5-Step Vehicle Registration (Daily & Monthly)
│   │   ├── subscriptions/                     # Active & Expired Subscriptions Tracker
│   │   ├── manager/                           # Manager sub-pages (entry-exit, members, reports, slot-management)
│   │   ├── owner/                             # Owner sub-pages (members, my-slots, payments, reports, settings)
│   │   └── pass-view/                         # Digital Pass View
│   ├── mock-data/
│   │   └── mock-data.service.ts               # Demo records, collections & fallback activities
│   └── shared/
│       ├── components/                        # Header, Sidebar, Loader
│       ├── constants/
│       ├── directives/
│       ├── models/
│       ├── pipes/
│       └── utils/
└── docs/architecture/
```

---

## 2. Unified Shared Dashboard Architecture (`SuperAdminDashboardComponent`)

> ⚠️ **CRITICAL RULE FOR TEAMMATES:**  
> `features/owner/dashboard/`, `features/manager/dashboard/`, এবং `features/guard/dashboard/` ফোল্ডারগুলো **ডিলিট করা হয়েছে**।  
> নতুন কোনো ড্যাশবোর্ড UI/logic পরিবর্তন করলে **শুধু `apps/frontend/src/app/features/super-admin/dashboard/`** ফোল্ডারেই করতে হবে।

- **Routing:** `/dashboard` সব রোলের জন্য `SuperAdminDashboardComponent` লোড করে।
- **Role Control (`RoleService.currentRole()` + `viewConfig()`):**
  | UI Section | `super-admin` | `owner` | `manager` | `guard` |
  |---|:---:|:---:|:---:|:---:|
  | `showTopStats` (4 KPI Cards) | ✅ | ❌ | ❌ | ❌ |
  | `showCollectionsBanner` | ✅ | ✅ | ❌ | ❌ |
  | `showManagerCollectionBox` | ❌ | ❌ | ✅ | ❌ |
  | `showGuardSubrow` (Quick Check-In/Out) | ❌ | ❌ | ❌ | ✅ |
  | `showPaymentHistory` (Recent Payments) | ✅ | ✅ | ✅ | ❌ |

- **Recent Activity Card (`displayActivities`):**
  - সর্বোচ্চ **৫টি** আইটেম দেখায় (`list.slice(0, 5)`).
  - ডাইনামিক কালার বক্স:
    - **IN (Entry):** Green soft box (`act-item--in`, badge `IN`, icon `login`)
    - **OUT (Exit):** Red soft box (`act-item--out`, badge `OUT`, icon `logout`)
    - **Monthly Pass:** Golden soft box (`act-item--monthly`, badge `MONTHLY`, icon `workspace_premium`)
  - ইন/আউট মেসেজে গেট নাম দেখানো হয় না — শুধু `Token (TN) · Name · Vehicle` দেখানো হয়।

- **Recent Payment History Card (`recentPayments`):**
  - Latest 5 payments, Sky/Cyan (`Monthly`) ও Lavender (`Daily`) soft-card ডিজাইন।
  - পেমেন্ট মেথড অনুযায়ী **`bKash`**, **`Nagad`**, **`Rocket`**, **`Cash`** MFS ব্যাজ/আইকন দেখায়।

---

## 3. Core Services & LocalStorage Keys

All data currently runs client-side using **Angular Signals + `localStorage`** (no backend API connected yet):

| Service | Responsibility | Storage Keys |
|---|---|---|
| `ParkingSlotService` | Floors, Zones, Slot Ranges, Zone Allocations, Directional Search, Vehicle Unit Sizes | `smart_parking_floors_v2`, `smart_parking_zones_v9`, `smart_parking_zone_allocations_v8`, `smart_parking_building_name` |
| `RegistrationService` | Subscriptions (`Active`/`Approved`/`Expired`), Auto-expiry, Serial `#1,2,3...`, Recent Activities | In-memory signals + syncs `smart_parking_vehicles` on Exit/Delete |
| `GuardEntryExitComponent` | Check-In / Check-Out Terminal, Token Search, Thermal/PDF Slip, Records | `smart_parking_vehicles` |
| `RoleService` | Current active role (`super-admin`, `owner`, `manager`, `guard`) | Local state |

---

## 4. Key Business Logic

### A. Multi-Floor & Zone Layout (`ParkingAreaComponent` + `ParkingSlotService`)
- **Default Floor:** কেবল `Ground Floor` (`floor-ground`) ডিফল্ট হিসেবে থাকে, যার ভেতর ৩টি ডিফল্ট জোন আছে:
  - **Zone A (`zone-a`):** 2-Wheelers (`Bike` বাম পাশে Cols 1–5, `Cycle` ডান পাশে Cols 6–10; 30 Slots)।
  - **Zone B (`zone-b`):** `Car` (Cols 1–5), `CNG` (Cols 6–8), `Rickshaw` (Cols 9–10); Dual-Bike Split সাপোর্ট করে (30 Slots)।
  - **Zone C (`zone-c`):** Heavy Vehicles (`Mini Bus`, `Bus`, `Truck`, `Pickup`, `Ambulance`, `Van`; 30 Slots)।
- **Visual Grid:** প্রতিটি জোনের স্লটগুলো **Left | Dashed Road Divider | Right** লেআউটে দেখায় (ডিফল্ট ও কাস্টম সব জোনের জন্য)।
- **Floor & Zone Customization / Deletion:**
  - **Building Name:** Header pill থেকে এডিট করা যায়।
  - **Add Floor (`openAddFloorModal`):** Building Name, Floor Name, Number of Zones (`1–6` dropdown), প্রতিটি জোনের নাম, কোড, স্লট সংখ্যা, অনুমোদিত গাড়ির ধরন ও `SlotRangeRule` (যেমন `C-01` থেকে `C-05 = Car`) সেট করা যায়।
  - **Customize / Delete Floor:** Floor Tab-এর ✏️ (`openEditFloorModal`) দিয়ে ফ্লোর Rename, জোনে এডিট/ডিলিট বা নতুন জোন যোগ করা যায়; কাস্টম ফ্লোর 🗑️ (`deleteFloor`) দিয়ে ডিলিট করা যায়।
  - **Customize / Delete Zone:** প্রতিটি জোনের `Customize` বাটন এবং কাস্টম জোনের `Delete` বাটন রয়েছে।

### B. Trailing Monthly Reserved Quota Logic
- প্রতিটি জোনে যতজন `Monthly` মেম্বার **এখনো পার্ক করেনি** (unparked quota), জোনের **শেষের দিকের (trailing)** ততগুলো স্লট `RESERVED` (amber dashed) হিসেবে সংরক্ষিত থাকে (`getPackageReservedSlotMap()`).
- যখন কোনো Monthly মেম্বার চেক-ইন করে, সে সামনের **প্রথম ফাঁকা স্লট** পায় (যেমন `B-03`), আর পেছনের reserved কোটা ১ কমে যায়।

### C. Entry/Exit, Token Lookup & Pre-Slot Sync (`GuardEntryExitComponent`)
- **Single Source of Truth:** `getNextAvailableSlot(category)` সরাসরি `slotService.zoneAllocations()` চেক করে, যাতে **Pre-Slot** এবং **Check-In Slot** সবসময় Parking Area-র প্রকৃত ফাঁকা স্লটের সাথে মিলে যায়।
- **Directional Search (`getDirectionalSearchOrder`):**
  - Zone A-তে `Cycle` হলে ডান পাশ (`A-06`+) থেকে এবং `Bike` হলে বাম পাশ (`A-01`+) থেকে স্লট খোঁজে।
  - Zone B-তে `Car` (`B-01`+), `CNG` (`B-06`+), `Rickshaw` (`B-09`+) নিজ নিজ লেন আগে দেখে।
- **Stale Vehicle Auto-Sync:** `searchMemberByToken()` চেক করে গাড়িটি সত্যিই `zoneAllocations()`-এ পার্ক করা আছে কিনা; যদি Parking Area-তে না থাকে তবে পুরনো `Parked` ফ্ল্যাগ অটো `Exited` করে চেক-ইন করতে দেয়।

### D. Subscriptions (`SubscriptionsListComponent`)
- Active মেম্বার এক্সিট করলে সরাসরি লিস্ট থেকে রিমুভ হয় (`Expired` লিস্টে যায় না) এবং সিরিয়াল নম্বর `#1, #2, #3...` অটো-সিকোয়েন্স থাকে।
- পেমেন্ট মেথড `Nagad` ইংরেজিতে দেখায়।

---

## 5. Application Routes (`app.routes.ts`)

- `/dashboard` → `SuperAdminDashboardComponent` (Shared for all 4 roles)
- `/registration` → `VehicleRegistrationComponent`
- `/subscriptions` → `SubscriptionsListComponent`
- `/parking-area` → `ParkingAreaComponent`
- `/entry-exit` → `EntryExitComponent`
- `/records` → `RecordsComponent`
- `/reports` → `ReportsAnalyticsComponent`
- `/payments` → `PaymentHistoryComponent` *(Placeholder)*
- `/settings` → `SettingsComponent`
- `/super-admin/owners`, `/super-admin/managers`, `/super-admin/security`, `/super-admin/packages`

---

## 6. Status Summary: Completed (✅) vs Remaining (⏳)

### ✅ Completed
1. Unified all 4 dashboards (`super-admin`, `owner`, `manager`, `guard`) into `SuperAdminDashboardComponent` using `RoleService` + `viewConfig()` (including **red background highlight** on `Exited` rows & badges in Today's Records), plus **Guard Terminal Overview** stat cards (`Currently Parked`, `Today's Check-In`, `Today's Exit`, `On Duty Guard`) in `GuardEntryExitComponent`.
2. Multi-floor Parking Area with Floor Builder, Building Name edit, Floor Customize/Delete (including **Ground Floor delete** whenever >1 floor exists), Zone Customize/Delete, **Floor/Zone Delete Confirmation Popup Modal**, and `SlotRangeRule` auto-division.
3. **Always-divided Left | Center Road Divider | Right** grid layout (`ceil(total/2)` Left, `floor(total/2)` Right, 5 per row down) for all zones.
4. **Strict Zone & Floor Allocation Rules:**
   - `isVehicleAllowedInZone()` strictly enforces each zone's selected `allowedVehicleTypes` / `slotRanges` (unselected vehicles never enter).
   - **Active-Parking-Floor-First + Auto-Shift:** Removed the manual Target Floor selector from Registration; Registrations & Guard Check-In automatically check the currently active Parking Area floor (`selectedFloorId`) first, and shift to the next floor only when the active floor has no matching zone or free slot.
   - **Bike / Car / Heavy Capacity Rules:** Bike/Cycle zones & slots = 1 vehicle per slot (Cars strictly blocked); Car slots = 1 Car or up to 2 Bikes; Heavy/Ambulance slots = 1 Heavy/Car or up to 3 Bikes/Cycles.
   - **Subscription-Based Trailing Monthly Reserved:** Custom zones start with 0 reserved slots; Monthly Pass subscribers reserve slots at the end of their assigned vehicle type's range (no `Away` text, clean `M` / `D` badges).
5. **Registration, Entry/Exit & Invoice Enhancements:** `01XXXXXXXXX` mobile validation, structured **Floor · Zone · Slot** boxes (`.fzs-box`, `.fzs-alloc-box`, `.fzs-exit-pill`) across Entry/Exit records, check-in allocation, and exit checkout; **Emerald Green** `FLOOR - ... • ZONE - ... • SLOT - ...` invoice banner & green **Monthly Pass (Active)** badge, `One Day Pass` label, and direct **View in Parking Area** floor/zone routing.
6. **Management, Responsive & Cleanup:** Removed all WhatsApp integrations; redesigned Owner Details & Staff Concierge modal (no side/top borders, clean card layout, red `×` close buttons); made sidebar, layout, and 5-step registration stepper fully responsive across mobile/tablet/desktop.
7. Stale mock `vehicles()` auto-sync in `searchMemberByToken()`, Subscriptions direct exit removal, and Dashboard Recent Activity / MFS Payment History formatting.
8. **Parking Area 3-State Slot Cards, Direct Zone Scroll & Entry/Exit Accuracy:**
   - **Direct View Parking Navigation:** `goToParkingArea()` passes `floorId`, `zoneId`, and `slot`, and `ParkingAreaComponent` switches to the exact floor/zone and scrolls directly to `#zone-<zoneId>`.
   - **3-State Slot Cards (No Golden Booked Box):** Booked slots (both Daily and Monthly) render in **Red** with an `M` (Monthly, emerald) or `D` (Daily, red) badge; Reserved quota slots are strictly **non-clickable** (`pointer-events: none`); Free slots render in **Green**.
   - **Direct Vehicle Type Display & Exact Slot/Zone Resolution:** Entry/Exit records, member check-in card, exit card, and slips display the exact vehicle type (e.g., `Ambulance`, `Truck`, `Microbus`, `CNG`) directly instead of `Other`; `GuardEntryExitComponent` delegates slot & zone lookup directly to `ParkingSlotService.findFirstFreeSlotForVehicle()` (with `unitSpan` + `isMonthly` support) and resolves zone names dynamically from `slotService.zones()`.
   - **Parking Area Manual Exit → Entry/Exit Sync & Reserved Cursor:** Exiting a vehicle manually from `ParkingAreaComponent` (`confirmExitVehicle`) now also marks the vehicle `Exited` in `smart_parking_vehicles` (syncing Guard Entry/Exit & Today's Records) and automatically restores the trailing `RESERVED` slot for Monthly members; Reserved slots show a `not-allowed` disabled cursor.
   - **Reserved Slot Accuracy Fix:** `getPackageReservedSlotMap()` now reads unfiltered allocations from `zoneSummaries()` (not from the display-filtered `summary.allocations` in `filteredZones`) so reserved slot count is always correct regardless of active status filter (Daily/Monthly/All) and correctly appears after a Monthly member exits.
9. **NestJS Backend Setup (`apps/backend`):** NestJS 11 TypeScript API server সেটআপ সম্পন্ন (`@nestjs/jwt` + `httpOnly` cookie, `bcryptjs`, `class-validator`, `helmet` + CORS, server-side `JwtAuthGuard`/`RolesGuard`, এবং ফ্রন্টএন্ডের সব মডিউলের `/api/*` controllers)।
10. **PostgreSQL `UsersRepository` ও Auth/Owners Clean Refactor:** `AuthService` এবং `OwnersService` থেকে সব SQL কুয়েরি সরিয়ে `apps/backend/src/database/users.repository.ts` (`UsersRepository`)-এ নেওয়া হয়েছে এবং `DatabaseModule` থেকে গ্লোবালি এক্সপোর্ট করা হয়েছে।
11. **Owners Management, Password Reveal ও Cross-Role Profile Photo (`avatarUrl`) Sync:** Super Admin-এর Owners Management-এ ডিরেক্ট রোল সুইচ না হয়ে Owner ডিটেইলস দেখার ফিক্স, Owner-এর পাসওয়ার্ড দেখার/আপডেট করার অপশন, Settings থেকে আপলোড করা ছবি PostgreSQL `users.avatar_url`-এ সেভ (`POST /api/owners/sync-profile`), এবং `OwnersService` + `OwnerService` হয়ে `owners-management`, `manager-management`, ও `security` (Guard) প্যানেলে সবার আপলোড করা প্রোফাইল ছবি রেন্ডারিং সম্পন্ন।
12. **Vehicle Registration SCSS ও Single-Page Print Unification:** `vehicle-registration.component.ts`-এর ইনলাইন CSS আলাদা করে `vehicle-registration.component.scss`-এ নেওয়া হয়েছে এবং নর্মাল ৫-স্টেপ ও রিনিউ পেমেন্ট—উভয় ক্ষেত্রেই একই `printInvoice()` এক-পেজ প্রিন্ট লজিকে একীভূত করা হয়েছে।

### ⏳ Pending / Remaining Work
1. **Standalone Payment History Page (`/payments`):** [payment-history.component.html](file:///home/gta/Smart%20Parking%20Management/apps/frontend/src/app/features/super-admin/payment-history/payment-history.component.html) এখনো placeholder অবস্থায় আছে — পূর্ণাঙ্গ টেবিল, ফিল্টার ও MFS ব্যাজসহ পেজ তৈরি করা বাকি।
2. **Direct First Check-In on New Subscription:** নতুন subscription তৈরি করার সাথে সাথেই প্রথমবার সরাসরি auto check-in হওয়ার অপশন (টোকেন সার্চ ছাড়াই)।
3. **Slot-Level Book / Fee / Reserved Quick Actions:** Parking Area-র প্রতিটি স্লটে সরাসরি `Book`, `Fee`, `Reserved` অ্যাকশন/স্ট্যাটাস অপশন আরও স্পষ্ট করা।
4. **Database & Frontend-Backend Integration:** `apps/backend` এ PostgreSQL / Prisma সংযোগ করে ফ্রন্টএন্ডকে `localStorage`/mock থেকে API তে যুক্ত করা।
5. **Merge Request #23 Reconciliation:** GitLab-এ MR #23 (`manager-dashboard.component.html`) merge হলে পুরনো ফাইলটি বাদ দিয়ে তার পরিবর্তনগুলো `SuperAdminDashboardComponent`-এ (`role === 'manager'`) পোর্ট করতে হবে।

---

## 7. Team & Git Guidelines

1. কাজ শুরু করার আগে সবসময় `git pull origin main` করুন।
2. ড্যাশবোর্ডের কোনো পরিবর্তন **শুধুমাত্র `features/super-admin/dashboard/`**-এ করুন (`owner/dashboard`, `manager/dashboard`, `guard/dashboard` আর নেই)।
3. প্রতি পরিবর্তনের পর `cd apps/frontend && npx ng build --configuration=development` চালিয়ে **0 errors** নিশ্চিত করুন।
