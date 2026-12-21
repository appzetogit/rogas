import { tKey } from "../../shared/i18n";

// What the vendor's business is called in the panel, by vendor type: a pantry shop is a "pantry", not a "kitchen".
// Every entry is a whole string per type, never a noun spliced into a sentence (pl/ru/uk/de inflect the noun).
// Home cook and cloud kitchen share the "kitchen" wording.

const GROUP_BY_TYPE = {
  home_cook: 'kitchen',
  cloud_kitchen: 'kitchen',
  restaurant: 'restaurant',
  catering: 'catering',
  pantry_shop: 'pantry',
  // Signup form labels
  'Home Cook': 'kitchen',
  'Cloud Kitchen': 'kitchen',
  'Restaurant': 'restaurant',
  'Catering': 'catering',
  'Pantry Shop': 'pantry',
};

const TERMS = {
  section: {
    kitchen: tKey("Kitchen"),
    restaurant: tKey("Restaurant"),
    catering: tKey("Catering"),
    pantry: tKey("Pantry"),
  },
  nameAndContact: {
    kitchen: tKey("Kitchen Name & Contact"),
    restaurant: tKey("Restaurant Name & Contact"),
    catering: tKey("Catering Name & Contact"),
    pantry: tKey("Pantry Name & Contact"),
  },
  name: {
    kitchen: tKey("Kitchen Name"),
    restaurant: tKey("Restaurant Name"),
    catering: tKey("Catering Name"),
    pantry: tKey("Pantry Name"),
  },
  nameRequired: {
    kitchen: tKey("Kitchen Name is required"),
    restaurant: tKey("Restaurant Name is required"),
    catering: tKey("Catering Name is required"),
    pantry: tKey("Pantry Name is required"),
  },
  namePlaceholder: {
    kitchen: tKey("Enter kitchen name"),
    restaurant: tKey("Enter restaurant name"),
    catering: tKey("Enter catering name"),
    pantry: tKey("Enter pantry name"),
  },
  detailsUpdated: {
    kitchen: tKey("Kitchen Details updated successfully!"),
    restaurant: tKey("Restaurant Details updated successfully!"),
    catering: tKey("Catering Details updated successfully!"),
    pantry: tKey("Pantry Details updated successfully!"),
  },
  updateFailed: {
    kitchen: tKey("Failed to update kitchen info"),
    restaurant: tKey("Failed to update restaurant info"),
    catering: tKey("Failed to update catering info"),
    pantry: tKey("Failed to update pantry info"),
  },
  locationPinRequired: {
    kitchen: tKey("Please set your kitchen location pin on the map (or use Live Location)."),
    restaurant: tKey("Please set your restaurant location pin on the map (or use Live Location)."),
    catering: tKey("Please set your catering location pin on the map (or use Live Location)."),
    pantry: tKey("Please set your pantry location pin on the map (or use Live Location)."),
  },
  nowOpen: {
    kitchen: tKey("Kitchen is now OPEN! 🍳"),
    restaurant: tKey("Restaurant is now OPEN! 🍳"),
    catering: tKey("Catering is now OPEN! 🍳"),
    pantry: tKey("Pantry is now OPEN! 🛒"),
  },
  openedSuccess: {
    kitchen: tKey("Kitchen successfully opened! 🍳"),
    restaurant: tKey("Restaurant successfully opened! 🍳"),
    catering: tKey("Catering successfully opened! 🍳"),
    pantry: tKey("Pantry successfully opened! 🛒"),
  },
  vacationClosed: {
    kitchen: tKey("Vacation mode activated. Kitchen is now closed 🌴"),
    restaurant: tKey("Vacation mode activated. Restaurant is now closed 🌴"),
    catering: tKey("Vacation mode activated. Catering is now closed 🌴"),
    pantry: tKey("Vacation mode activated. Pantry is now closed 🌴"),
  },
  allOrdersReady: {
    kitchen: tKey("All kitchen orders marked as READY ✓"),
    restaurant: tKey("All restaurant orders marked as READY ✓"),
    catering: tKey("All catering orders marked as READY ✓"),
    pantry: tKey("All pantry orders marked as READY ✓"),
  },
  deleteNothingPending: {
    kitchen: tKey("Nothing is pending, so you can delete your account. Your kitchen, meals and plans will be removed permanently. This cannot be undone."),
    restaurant: tKey("Nothing is pending, so you can delete your account. Your restaurant, meals and plans will be removed permanently. This cannot be undone."),
    catering: tKey("Nothing is pending, so you can delete your account. Your catering, meals and plans will be removed permanently. This cannot be undone."),
    pantry: tKey("Nothing is pending, so you can delete your account. Your pantry and its items will be removed permanently. This cannot be undone."),
  },
  plansIntro: {
    kitchen: tKey("Customers can subscribe to your kitchen only through the plans you create here. The food price comes from your meal prices; VAT and the platform fee are added automatically."),
    restaurant: tKey("Customers can subscribe to your restaurant only through the plans you create here. The food price comes from your meal prices; VAT and the platform fee are added automatically."),
    catering: tKey("Customers can subscribe to your catering only through the plans you create here. The food price comes from your meal prices; VAT and the platform fee are added automatically."),
    pantry: tKey("Customers can subscribe to your pantry only through the plans you create here. The food price comes from your meal prices; VAT and the platform fee are added automatically."),
  },
  signupHeading: {
    kitchen: tKey("TELL US ABOUT YOUR KITCHEN"),
    restaurant: tKey("TELL US ABOUT YOUR RESTAURANT"),
    catering: tKey("TELL US ABOUT YOUR CATERING"),
    pantry: tKey("TELL US ABOUT YOUR PANTRY"),
  },
  signupNameLabel: {
    kitchen: tKey("BUSINESS / KITCHEN NAME"),
    restaurant: tKey("RESTAURANT NAME"),
    catering: tKey("CATERING NAME"),
    pantry: tKey("PANTRY NAME"),
  },
  signupNameRequired: {
    kitchen: tKey("Please enter your business / kitchen name!"),
    restaurant: tKey("Please enter your restaurant name!"),
    catering: tKey("Please enter your catering name!"),
    pantry: tKey("Please enter your pantry name!"),
  },
};

/** The English key for `term` matching this vendor type (backend key or signup label); kitchen wording when unknown. */
export function vendorTerm(vendorType, term) {
  const group = GROUP_BY_TYPE[vendorType] || 'kitchen';
  return TERMS[term]?.[group] || TERMS[term]?.kitchen || term;
}

