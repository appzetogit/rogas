/**
 * DailyMealBox admin sidebar: one section per subject, each with its own sub-pages.
 *
 * Role visibility:
 *   roles: undefined  → visible to all admins
 *   roles: ['SUPER_ADMIN', 'ACCOUNTANT']  → visible only to those roles
 * Custom roles see a section when their permission for the section's module (AdminSidebar labelToModuleMap) allows view.
 */

const link = (label, path, icon, roles) => ({ type: "link", label, path: `/admin/food${path ? `/${path}` : ""}`, icon, ...(roles ? { roles } : {}) });

export const adminSidebarMenu = [
  {
    type: "section",
    label: "OVERVIEW",
    items: [
      link("Dashboard", "", "LayoutDashboard"),
      link("Live Operations Map", "live-map", "MapPin", ["SUPER_ADMIN", "CITY_MANAGER", "FLEET_MANAGER"]),
      link("Alerts", "dmb/alerts", "AlertTriangle"),
    ],
  },

  {
    type: "section",
    label: "ORDERS",
    roles: ["SUPER_ADMIN", "CITY_MANAGER", "CUSTOMER_SERVICE", "ACCOUNTANT"],
    items: [
      link("Today's Orders", "orders/today", "Package"),
      link("All Orders", "orders/all", "FileText"),
      link("Delivered", "orders/delivered", "CheckCircle2"),
      link("Cancelled", "orders/canceled", "X"),
      link("Refunded", "orders/refunded", "Receipt"),
      link("Subscriptions", "subscribers", "Calendar"),
      link("Credit Notes", "dmb/credit-notes", "Receipt", ["SUPER_ADMIN", "ACCOUNTANT", "CUSTOMER_SERVICE"]),
    ],
  },

  {
    type: "section",
    label: "VENDORS",
    roles: ["SUPER_ADMIN", "CITY_MANAGER", "CUSTOMER_SERVICE"],
    items: [
      link("Vendor List", "restaurants", "Building2"),
      link("New Vendor Requests", "vendor-request", "UserCog"),
      link("Zone Change Requests", "vendor-zone-requests", "MapPin"),
      link("Kitchen Partners", "kitchen-partners", "Building2"),
      link("Home Cooks", "dmb/home-cooks", "UtensilsCrossed"),
      link("Medical Specialisms", "dmb/specialisms", "Award"),
      link("Eco Packaging", "dmb/eco", "Award"),
      link("Hot / Cold Labels", "dmb/temperature", "Zap"),
      link("Reviews & Replies", "dmb/reviews", "MessageSquare"),
      link("Delivery Partner Requests", "dmb/fleet-requests", "Truck"),
      link("Meal Unavailability", "service/vendor", "Calendar"),
    ],
  },

  {
    type: "section",
    label: "PANTRY CATALOG",
    roles: ["SUPER_ADMIN", "CITY_MANAGER"],
    items: [
      link("Pantry Items", "foods", "Package"),
      link("Categories", "categories", "FolderTree"),
      link("Item Approval", "food-approval", "CheckCircle2"),
      link("Bulk Upload", "restaurants/menu-bulk-upload", "Database"),
      link("Live Stock", "dmb/stock", "Package"),
      link("Pantry Returns", "dmb/pantry-returns", "Receipt"),
    ],
  },

  {
    type: "section",
    label: "DELIVERYMAN",
    roles: ["SUPER_ADMIN", "CITY_MANAGER", "FLEET_MANAGER"],
    items: [
      link("New Join Requests", "delivery-partners/join-request", "UserCog"),
      link("Deliveryman List", "delivery-partners", "Users"),
      link("Shift Requests", "delivery-partners/shift-requests", "Clock"),
      link("Unavailability Requests", "service/delivery", "Calendar"),
      link("Attendance", "delivery-partners/attendance", "CheckCircle2"),
      link("Reviews", "delivery-partners/reviews", "MessageSquare"),
      link("Driver Assignments", "delivery-partners/assignments", "Truck"),
      link("Hubs", "delivery-partners/hubs", "Building2"),
    ],
  },

  {
    type: "section",
    label: "DRIVER MONEY",
    roles: ["SUPER_ADMIN", "CITY_MANAGER", "FLEET_MANAGER", "ACCOUNTANT"],
    items: [
      link("Driver Pay", "delivery-partners/rates", "DollarSign"),
      link("Manual Bonus", "delivery-partners/bonus", "Gift"),
      link("Earnings", "delivery-partners/earnings", "PiggyBank"),
      link("Wallets", "delivery-boy-wallet", "Wallet"),
      link("Withdrawals", "delivery-withdrawal", "CreditCard"),
      link("Cash on Delivery", "dmb/cod", "Wallet", ["SUPER_ADMIN", "ACCOUNTANT"]),
      link("Cash Limit", "delivery-cash-limit", "Wallet"),
      link("Cash Settlements", "cash-limit-settlement", "Receipt"),
    ],
  },

  {
    type: "section",
    label: "CUSTOMERS",
    roles: ["SUPER_ADMIN", "CITY_MANAGER", "CUSTOMER_SERVICE", "MARKETING_MANAGER"],
    items: [
      link("Customer List", "customers", "Users"),
      link("Wallets", "customers/wallets", "Wallet"),
      link("Bad-Debt Customers", "dmb/bad-debt", "AlertTriangle"),
      link("Segments", "dmb/segments", "FolderTree"),
      link("GDPR Requests", "dmb/gdpr", "Lock"),
      link("Feedback", "contact-messages", "MessageSquare"),
    ],
  },

  {
    type: "section",
    label: "OFFICE (B2B)",
    roles: ["SUPER_ADMIN", "ACCOUNTANT", "CUSTOMER_SERVICE"],
    items: [
      link("New Office Requests", "office-approvals", "Building2"),
      link("Approved Offices", "approved-offices", "CheckCircle2"),
      link("Office Payments", "office-payments", "CreditCard"),
    ],
  },

  {
    type: "section",
    label: "SUPPORT",
    roles: ["SUPER_ADMIN", "CITY_MANAGER", "CUSTOMER_SERVICE", "FLEET_MANAGER"],
    items: [
      link("Complaint Inbox", "complaints", "MessageSquare"),
      link("Refund Requests", "service/customer", "Receipt"),
      link("Vendor Tickets", "support-tickets", "MessageSquare"),
      link("Driver Tickets", "delivery-support-tickets", "MessageSquare"),
      link("Emergency Help", "delivery-emergency-help", "Phone"),
    ],
  },

  {
    type: "section",
    label: "MONEY",
    roles: ["SUPER_ADMIN", "ACCOUNTANT"],
    items: [
      link("Fee Management", "fee-management", "DollarSign"),
      link("Financial Overview", "financial", "DollarSign"),
      link("Vendor Earnings", "vendor-earnings", "PiggyBank"),
      link("Vendor Withdrawals", "restaurant-withdraws", "CreditCard"),
      link("Settlement Statements", "dmb/settlements", "Receipt"),
      link("Payment Providers", "payments", "CreditCard", ["SUPER_ADMIN"]),
    ],
  },

  {
    type: "section",
    label: "REPORTS",
    roles: ["SUPER_ADMIN", "ACCOUNTANT", "CITY_MANAGER"],
    items: [
      link("Transactions", "transaction-report", "FileText"),
      link("Orders", "order-report/regular", "FileText"),
      link("Vendors", "restaurant-report", "FileText"),
      link("Tax / VAT", "tax-report", "Receipt"),
      link("Feedback", "customer-report/feedback-experience", "MessageSquare"),
    ],
  },

  {
    type: "section",
    label: "ZONES & DELIVERY",
    roles: ["SUPER_ADMIN", "CITY_MANAGER"],
    items: [
      link("Cities & Zones", "cities", "Globe"),
      link("Zone Ranking", "zone-ranking", "MapPin"),
      link("Delivery Slots", "vendor-timing", "Clock"),
      link("Holidays", "dmb/holidays", "Calendar"),
    ],
  },

  {
    type: "section",
    label: "MARKETING",
    roles: ["SUPER_ADMIN", "MARKETING_MANAGER", "CITY_MANAGER", "ACCOUNTANT", "CUSTOMER_SERVICE"],
    items: [
      link("Coupons", "coupons", "Gift"),
      link("Banners", "banners", "Image"),
      link("Referrals", "referral-settings", "Gift"),
      link("Reward Points", "dmb/loyalty", "Award"),
      link("Broadcast Notification", "broadcast-notification", "Bell"),
      link("Growth", "dmb/growth", "Megaphone"),
      link("Expansion Demand", "dmb/expansion-demand", "MapPin"),
    ],
  },

  {
    type: "section",
    label: "CONTENT",
    roles: ["SUPER_ADMIN", "WEB_MANAGER", "MARKETING_MANAGER"],
    items: [
      link("Legal Documents", "dmb/legal", "FileText"),
      link("About Us", "pages-social-media/about", "Globe"),
      link("Languages", "languages", "Globe"),
      link("Translations", "translations", "FileText"),
      link("Email", "email", "Mail"),
    ],
  },

  {
    type: "section",
    label: "SYSTEM",
    roles: ["SUPER_ADMIN"],
    items: [
      link("Admin Controls (ACM)", "dmb/controls", "Settings"),
      link("Scheduled Jobs", "dmb/jobs", "Clock"),
      link("Roles & Permissions", "roles-permissions", "Lock"),
      link("Employees", "employee-role", "Users"),
      link("Audit Log", "audit-logs", "FileText"),
      link("Security & Encryption", "dmb/security", "Lock"),
      link("Integrations", "dmb/integrations", "Link"),
      link("Business Setup", "business-setup", "Settings"),
      link("Theme", "theme-settings", "Palette"),
      link("Developer Controls", "developer-settings", "Code"),
    ],
  },
];
