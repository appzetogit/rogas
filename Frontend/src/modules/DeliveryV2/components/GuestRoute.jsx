import { Navigate } from "react-router-dom"
import { isModuleAuthenticated } from "@food/utils/auth"

// Auth screens (welcome / login) for signed-out partners only. The app wrapper opens the login URL on every launch,
// so a partner who is still signed in goes straight to the dashboard until they log out themselves.
export default function GuestRoute({ children }) {
  if (isModuleAuthenticated("delivery")) {
    return <Navigate to="/food/delivery" replace />
  }

  return children
}
