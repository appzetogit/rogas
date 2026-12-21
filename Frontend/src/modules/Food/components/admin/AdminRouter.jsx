import { Suspense, lazy } from "react";
import { Routes, Route, Navigate } from "react-router-dom";
import ProtectedRoute from "./ProtectedRoute";
import AdminLayout from "./AdminLayout";
import Loader from "@food/components/Loader";

const AdminHome = lazy(() => import("@food/pages/admin/AdminHome"));
const AdminProfile = lazy(() => import("@food/pages/admin/AdminProfile"));
const AdminSettings = lazy(() => import("@food/pages/admin/AdminSettings"));
const FoodApproval = lazy(() => import("@food/pages/admin/restaurant/FoodApproval"));
const OrdersPage = lazy(() => import("@food/pages/admin/orders/OrdersPage"));
const Category = lazy(() => import("@food/pages/admin/categories/Category"));
const ReferralSettings = lazy(() => import("@food/pages/admin/referral-settings/ReferralSettings"));
// Restaurant Management
const ZoneRanking = lazy(() => import("@food/pages/admin/restaurant/ZoneRanking"));
const RestaurantsList = lazy(() => import("@food/pages/admin/restaurant/RestaurantsList"));
const AddRestaurant = lazy(() => import("@food/pages/admin/restaurant/AddRestaurant"));
const VendorRequest = lazy(() => import("@food/pages/admin/restaurant/VendorRequest"));
const AdminAllSubscribers = lazy(() => import("@food/pages/admin/restaurant/AdminAllSubscribers"));
const VendorTiming = lazy(() => import("@food/pages/admin/restaurant/VendorTiming"));
const LanguagesPage = lazy(() => import("@food/pages/admin/i18n/LanguagesPage"));
const TranslationsPage = lazy(() => import("@food/pages/admin/i18n/TranslationsPage"));
const PaymentsPage = lazy(() => import("@food/pages/admin/payments/PaymentsPage"));
const EmailPage = lazy(() => import("@food/pages/admin/email/EmailPage"));
const MenuBulkUpload = lazy(() => import("@food/pages/admin/restaurant/MenuBulkUpload"));
// Food Management
const FoodsList = lazy(() => import("@food/pages/admin/foods/FoodsList"));
// Promotions Management
const Coupons = lazy(() => import("@food/pages/admin/dmb/CouponsPage"));
const Banners = lazy(() => import("@food/pages/admin/dmb/BannersPage"));

// Help & Support
const ContactMessages = lazy(() => import("@food/pages/admin/ContactMessages"));
// Customer Management
const Customers = lazy(() => import("@food/pages/admin/Customers"));
const CustomerWalletScreen = lazy(() => import("@food/pages/admin/CustomerWalletScreen"));
// Kitchen Partners Management
const KitchenPartnersList = lazy(() => import("@food/pages/admin/kitchen-partners/KitchenPartnersList"));
const SupportTickets = lazy(() => import("@food/pages/admin/SupportTickets"));
const DmbLoyalty = lazy(() => import("@food/pages/admin/dmb/LoyaltyPage"));
const FeeManagement = lazy(() => import("@food/pages/admin/dmb/FeeManagementPage"));
// Deliveryman Management
const DeliveryCashLimit = lazy(() => import("@food/pages/admin/DeliveryCashLimit"));
const CashLimitSettlement = lazy(() => import("@food/pages/admin/CashLimitSettlement"));
const DeliveryWithdrawal = lazy(() => import("@food/pages/admin/DeliveryWithdrawal"));
const DeliveryBoyWallet = lazy(() => import("@food/pages/admin/DeliveryBoyWallet"));
const DeliveryEmergencyHelp = lazy(() => import("@food/pages/admin/DeliveryEmergencyHelp"));
const DeliverySupportTickets = lazy(() => import("@food/pages/admin/DeliverySupportTickets"));
const JoinRequest = lazy(() => import("@food/pages/admin/delivery-partners/JoinRequest"));
const ShiftChangeRequests = lazy(() => import("@food/pages/admin/delivery-partners/ShiftChangeRequests"));
const DeliverymanList = lazy(() => import("@food/pages/admin/delivery-partners/DeliverymanList"));
const DeliverymanReviews = lazy(() => import("@food/pages/admin/delivery-partners/DeliverymanReviews"));
const DeliverymanBonus = lazy(() => import("@food/pages/admin/delivery-partners/DeliverymanBonus"));
const DeliveryEarnings = lazy(() => import("@food/pages/admin/delivery-partners/DeliveryEarnings"));
const DriverAttendance = lazy(() => import("@food/pages/admin/delivery-partners/DriverAttendance"));
const DriverAssignments = lazy(() => import("@food/pages/admin/delivery-partners/DriverAssignments"));
const DriverRates = lazy(() => import("@food/pages/admin/delivery-partners/DriverRates"));
const Hubs = lazy(() => import("@food/pages/admin/delivery-partners/Hubs"));
// Disbursement Management
// Report Management
const TransactionReport = lazy(() => import("@food/pages/admin/dmb/ReportsPages").then((m) => ({ default: m.TransactionsReportPage })));
const RegularOrderReport = lazy(() => import("@food/pages/admin/dmb/ReportsPages").then((m) => ({ default: m.OrdersReportPage })));
const RestaurantReport = lazy(() => import("@food/pages/admin/dmb/ReportsPages").then((m) => ({ default: m.VendorsReportPage })));
const FeedbackExperienceReport = lazy(() => import("@food/pages/admin/dmb/ReportsPages").then((m) => ({ default: m.FeedbackReportPage })));
const TaxReport = lazy(() => import("@food/pages/admin/dmb/ReportsPages").then((m) => ({ default: m.TaxReportPage })));
// Transaction Management
const RestaurantWithdraws = lazy(() => import("@food/pages/admin/transactions/RestaurantWithdraws"));
const VendorEarnings = lazy(() => import("@food/pages/admin/transactions/VendorEarnings"));
// Employee Management
const EmployeeRole = lazy(() => import("@food/pages/admin/employees/EmployeeRole"));
const RolesPermissions = lazy(() => import("@food/pages/admin/employees/RolesPermissions"));
// Business Settings
const BusinessSetup = lazy(() => import("@food/pages/admin/settings/BusinessSetup"));
const ThemeSettings = lazy(() => import("@food/pages/admin/settings/ThemeSettings"));
const AboutUs = lazy(() => import("@food/pages/admin/settings/AboutUs"));
// System Settings
const NotificationBroadcast = lazy(() => import("@food/pages/admin/system/NotificationBroadcast"));
const AdminNotifications = lazy(() => import("@food/pages/admin/system/AdminNotifications"));
const EditRestaurant = lazy(() => import("@food/pages/admin/restaurant/EditRestaurant"));
const VendorSubscriberDetails = lazy(() => import("@food/pages/admin/restaurant/VendorSubscriberDetails"));
const AdminLogin = lazy(() => import("@food/pages/admin/auth/AdminLogin"));
const AdminSignup = lazy(() => import("@food/pages/admin/auth/AdminSignup"));
const AdminForgotPassword = lazy(() => import("@food/pages/admin/auth/AdminForgotPassword"));

// ─── PRD New Pages ────────────────────────────────────────────────────────
const LiveOperationsMap   = lazy(() => import("@food/pages/admin/LiveOperationsMap"));
const ComplaintInbox      = lazy(() => import("@food/pages/admin/ComplaintInbox"));
const ComplaintDetail     = lazy(() => import("@food/pages/admin/ComplaintDetail"));
const FinancialManagement = lazy(() => import("@food/pages/admin/FinancialManagement"));
const CityManagement      = lazy(() => import("@food/pages/admin/CityManagement"));
const MainZoneMap         = lazy(() => import("@food/pages/admin/MainZoneMap"));
const AuditLogs             = lazy(() => import("@food/pages/admin/AuditLogs"));
const OfficeOnboardingRequests = lazy(() => import("@food/pages/admin/office/OfficeOnboardingRequests"));
const ApprovedOffices = lazy(() => import("@food/pages/admin/office/ApprovedOffices"));
const OfficePayments  = lazy(() => import("@food/pages/admin/office/OfficePayments"));
// Service Management
const AdminDeliveryService = lazy(() => import("@food/pages/admin/service-management/AdminDeliveryService"));
const AdminVendorService = lazy(() => import("@food/pages/admin/service-management/AdminVendorService"));
const AdminCustomerService = lazy(() => import("@food/pages/admin/service-management/AdminCustomerService"));
const DeveloperSettingsPage = lazy(() => import("@food/pages/admin/DeveloperSettingsPage"));
// Amendment v2 Extra (platform controls & compliance)
const DmbControls = lazy(() => import("@food/pages/admin/dmb/ControlsPage"));
const DmbAlerts = lazy(() => import("@food/pages/admin/dmb/OperationsPages").then((m) => ({ default: m.AlertsPage })));
const DmbJobs = lazy(() => import("@food/pages/admin/dmb/OperationsPages").then((m) => ({ default: m.JobsPage })));
const DmbHolidays = lazy(() => import("@food/pages/admin/dmb/OperationsPages").then((m) => ({ default: m.HolidaysPage })));
const DmbExpansion = lazy(() => import("@food/pages/admin/dmb/OperationsPages").then((m) => ({ default: m.ExpansionDemandPage })));
const DmbGdpr = lazy(() => import("@food/pages/admin/dmb/CustomerPages").then((m) => ({ default: m.GdprRequestsPage })));
const DmbCreditNotes = lazy(() => import("@food/pages/admin/dmb/CustomerPages").then((m) => ({ default: m.CreditNotesPage })));
const DmbBadDebt = lazy(() => import("@food/pages/admin/dmb/CustomerPages").then((m) => ({ default: m.BadDebtPage })));
const DmbSegments = lazy(() => import("@food/pages/admin/dmb/CustomerPages").then((m) => ({ default: m.SegmentsPage })));
const DmbLegal = lazy(() => import("@food/pages/admin/dmb/CustomerPages").then((m) => ({ default: m.LegalPage })));
const DmbHomeCooks = lazy(() => import("@food/pages/admin/dmb/VendorPages").then((m) => ({ default: m.HomeCooksPage })));
const DmbSettlements = lazy(() => import("@food/pages/admin/dmb/VendorPages").then((m) => ({ default: m.SettlementsPage })));
const DmbFleetRequests = lazy(() => import("@food/pages/admin/dmb/VendorPages").then((m) => ({ default: m.FleetRequestsPage })));
const DmbEco = lazy(() => import("@food/pages/admin/dmb/VendorPages").then((m) => ({ default: m.EcoVendorsPage })));
const DmbSpecialisms = lazy(() => import("@food/pages/admin/dmb/VendorPages").then((m) => ({ default: m.SpecialismsPage })));
const DmbTemperature = lazy(() => import("@food/pages/admin/dmb/VendorPages").then((m) => ({ default: m.TemperaturePage })));
const DmbReviews = lazy(() => import("@food/pages/admin/dmb/VendorPages").then((m) => ({ default: m.ReviewModerationPage })));
const DmbTodaysOrders = lazy(() => import("@food/pages/admin/dmb/TodaysOrders"));
const DmbStock = lazy(() => import("@food/pages/admin/dmb/ReportPages").then((m) => ({ default: m.StockPage })));
const DmbPantryReturns = lazy(() => import("@food/pages/admin/dmb/ReportPages").then((m) => ({ default: m.PantryReturnsPage })));
const DmbGrowth = lazy(() => import("@food/pages/admin/dmb/ReportPages").then((m) => ({ default: m.GrowthPage })));
const DmbIntegrations = lazy(() => import("@food/pages/admin/dmb/ReportPages").then((m) => ({ default: m.IntegrationsPage })));
const DmbSecurity = lazy(() => import("@food/pages/admin/dmb/ReportPages").then((m) => ({ default: m.SecurityPage })));
const DmbCod = lazy(() => import("@food/pages/admin/dmb/CodPage"));

export default function AdminRouter() {
  return (
    <Suspense fallback={<Loader />}>
      <Routes>
        {/* Protected Routes - With Layout */}
        {/* Admin Login - Same as earlier */}
        <Route path="login" element={<AdminLogin />} />
        <Route path="forgot-password" element={<AdminForgotPassword />} />
        <Route path="signup" element={<AdminSignup />} />

        {/* Protected Routes - With Layout */}
        <Route
          element={
            <ProtectedRoute>
              <AdminLayout />
            </ProtectedRoute>
          }
        >
          {/* Default Admin Redirect */}
          <Route path="/" element={<Navigate to="food" replace />} />

          {/* FOOD ADMIN - All food related routes nested here */}
          <Route path="food/*">
            <Route index element={<AdminHome />} />
            <Route path="profile" element={<AdminProfile />} />
            <Route path="settings" element={<AdminSettings />} />
            
            {/* ORDER MANAGEMENT */}
            <Route path="orders/today" element={<DmbTodaysOrders />} />
            <Route path="orders/all" element={<OrdersPage statusKey="all" />} />
            {/* ... other order routes ... */}
            <Route path="orders/delivered" element={<OrdersPage statusKey="delivered" />} />
            <Route path="orders/canceled" element={<OrdersPage statusKey="canceled" />} />
            <Route path="orders/refunded" element={<OrdersPage statusKey="refunded" />} />

            {/* VENDOR MANAGEMENT */}
            <Route path="vendor-request" element={<VendorRequest key="registration" mode="registration" />} />
            <Route path="vendor-zone-requests" element={<VendorRequest key="zone_change" mode="zone_change" />} />
            <Route path="subscribers" element={<AdminAllSubscribers />} />
            <Route path="vendor-timing" element={<VendorTiming />} />
            <Route path="languages" element={<LanguagesPage />} />
            <Route path="translations" element={<TranslationsPage />} />
            <Route path="payments" element={<PaymentsPage />} />
            <Route path="email" element={<EmailPage />} />

            {/* RESTAURANT MANAGEMENT */}
            {/* Zones are made under City & Sub-Zones only; old Zone Setup links land there. */}
            <Route path="zone-setup/*" element={<Navigate to="/admin/food/cities" replace />} />
            <Route path="zone-ranking" element={<ZoneRanking />} />
            <Route path="food-approval" element={<FoodApproval />} />
            <Route path="restaurants" element={<RestaurantsList />} />
            <Route path="restaurants/add" element={<AddRestaurant />} />
            <Route path="restaurants/edit/:id" element={<EditRestaurant />} />
            <Route path="vendors/:id/subscribers/:subId" element={<VendorSubscriberDetails />} />
            <Route path="restaurants/commission" element={<Navigate to="/admin/food/fee-management" replace />} />
            <Route path="restaurants/menu-bulk-upload" element={<MenuBulkUpload />} />

            {/* FOOD & CATEGORY MANAGEMENT */}
            <Route path="categories" element={<Category />} />
            <Route path="referral-settings" element={<ReferralSettings />} />
            <Route path="foods" element={<FoodsList />} />

            {/* PROMOTIONS, CUSTOMERS, DELIVERYMEN, etc. */}
            <Route path="coupons" element={<Coupons />} />
            <Route path="banners" element={<Banners />} />
            
            <Route path="contact-messages" element={<ContactMessages />} />
            
            <Route path="kitchen-partners" element={<KitchenPartnersList />} />

            {/* Customers */}
            <Route path="customers" element={<Customers />} />
            <Route path="customers/wallets" element={<CustomerWalletScreen />} />
            <Route path="support-tickets" element={<SupportTickets />} />
            <Route path="loyalty-point/report" element={<Navigate to="/admin/food/dmb/loyalty" replace />} />

            <Route path="delivery-cash-limit" element={<DeliveryCashLimit />} />
            <Route path="cash-limit-settlement" element={<CashLimitSettlement />} />
            <Route path="delivery-withdrawal" element={<DeliveryWithdrawal />} />
            <Route path="delivery-boy-wallet" element={<DeliveryBoyWallet />} />
            <Route path="delivery-emergency-help" element={<DeliveryEmergencyHelp />} />
            <Route path="delivery-support-tickets" element={<DeliverySupportTickets />} />
            <Route path="delivery-partners" element={<DeliverymanList />} />
            <Route path="delivery-partners/join-request" element={<JoinRequest />} />
            <Route path="delivery-partners/reviews" element={<DeliverymanReviews />} />
            <Route path="delivery-partners/bonus" element={<DeliverymanBonus />} />
            <Route path="delivery-partners/earnings" element={<DeliveryEarnings />} />
            <Route path="delivery-partners/shift-requests" element={<ShiftChangeRequests />} />
            <Route path="delivery-partners/attendance" element={<DriverAttendance />} />
            <Route path="delivery-partners/assignments" element={<DriverAssignments />} />
            <Route path="delivery-partners/rates" element={<DriverRates />} />
            <Route path="delivery-partners/hubs" element={<Hubs />} />
            <Route path="pantry-delivery-fee" element={<Navigate to="/admin/food/fee-management" replace />} />


            {/* REPORTS & SETTINGS */}
            <Route path="transaction-report" element={<TransactionReport />} />
            <Route path="order-report/regular" element={<RegularOrderReport />} />
            <Route path="restaurant-report" element={<RestaurantReport />} />
            <Route path="customer-report/feedback-experience" element={<FeedbackExperienceReport />} />
            <Route path="tax-report" element={<TaxReport />} />
            
            <Route path="restaurant-withdraws" element={<RestaurantWithdraws />} />
            <Route path="vendor-earnings" element={<VendorEarnings />} />
            
            <Route path="employee-role" element={<EmployeeRole />} />
            <Route path="roles-permissions" element={<RolesPermissions />} />

            {/* SYSTEM & BUSINESS SETTINGS */}
            <Route path="business-setup" element={<BusinessSetup />} />
            <Route path="theme-settings" element={<ThemeSettings />} />
            <Route path="pages-social-media/about" element={<AboutUs />} />
            
            <Route path="notifications" element={<AdminNotifications />} />
            <Route path="broadcast-notification" element={<NotificationBroadcast />} />
            {/* PRD NEW ROUTES */}
            {/* AP-02 Live Operations Map */}
            <Route path="live-map" element={<LiveOperationsMap />} />
            {/* AP-03 Feature Toggles */}
            {/* AP-04 Complaints */}
            <Route path="complaints" element={<ComplaintInbox />} />
            <Route path="complaints/:id" element={<ComplaintDetail />} />
            {/* AP-07 Financial (fleet invoices + VAT) */}
            <Route path="financial" element={<FinancialManagement />} />
            {/* AP-08 City Management */}
            <Route path="cities" element={<CityManagement />} />
            <Route path="cities/:id/map" element={<MainZoneMap />} />
            {/* AP-10 Manual Order */}
            {/* AP-12 Environment */}
            {/* AP-13 OTA Config */}
            {/* Fleet Manager (FM-01/02/03) */}
            {/* AP-05 Audit Logs */}
            <Route path="audit-logs" element={<AuditLogs />} />
            {/* AP-09 Integration Settings */}
            {/* Office Approvals */}
            <Route path="office-approvals" element={<OfficeOnboardingRequests />} />
            <Route path="office-approvals/:id" element={<OfficeOnboardingRequests />} />
            <Route path="approved-offices" element={<ApprovedOffices />} />
            <Route path="office-payments"  element={<OfficePayments />} />
            {/* SERVICE MANAGEMENT */}
            <Route path="service/delivery" element={<AdminDeliveryService />} />
            <Route path="service/vendor" element={<AdminVendorService />} />
            <Route path="service/customer" element={<AdminCustomerService />} />
            {/* DEVELOPER SETTINGS */}
            <Route path="developer-settings" element={<DeveloperSettingsPage />} />
            {/* AMENDMENT v2 EXTRA — platform controls & compliance */}
            <Route path="dmb/controls" element={<DmbControls />} />
            <Route path="dmb/alerts" element={<DmbAlerts />} />
            <Route path="dmb/jobs" element={<DmbJobs />} />
            <Route path="dmb/holidays" element={<DmbHolidays />} />
            <Route path="dmb/zone-fees" element={<Navigate to="/admin/food/fee-management" replace />} />
            <Route path="fee-management" element={<FeeManagement />} />
            <Route path="dmb/expansion-demand" element={<DmbExpansion />} />
            <Route path="dmb/bad-debt" element={<DmbBadDebt />} />
            <Route path="dmb/credit-notes" element={<DmbCreditNotes />} />
            <Route path="dmb/gdpr" element={<DmbGdpr />} />
            <Route path="dmb/segments" element={<DmbSegments />} />
            <Route path="dmb/legal" element={<DmbLegal />} />
            <Route path="dmb/home-cooks" element={<DmbHomeCooks />} />
            <Route path="dmb/settlements" element={<DmbSettlements />} />
            <Route path="dmb/fleet-requests" element={<DmbFleetRequests />} />
            <Route path="dmb/eco" element={<DmbEco />} />
            <Route path="dmb/specialisms" element={<DmbSpecialisms />} />
            <Route path="dmb/temperature" element={<DmbTemperature />} />
            <Route path="dmb/reviews" element={<DmbReviews />} />
            <Route path="dmb/stock" element={<DmbStock />} />
            <Route path="dmb/pantry-returns" element={<DmbPantryReturns />} />
            <Route path="dmb/growth" element={<DmbGrowth />} />
            <Route path="dmb/integrations" element={<DmbIntegrations />} />
            <Route path="dmb/security" element={<DmbSecurity />} />
            <Route path="dmb/cod" element={<DmbCod />} />
            <Route path="dmb/loyalty" element={<DmbLoyalty />} />
          </Route>
        </Route>

        {/* Redirect unknown admin routes to food admin */}
        <Route path="*" element={<Navigate to="/admin/food" replace />} />
      </Routes>
    </Suspense>
  );
}
