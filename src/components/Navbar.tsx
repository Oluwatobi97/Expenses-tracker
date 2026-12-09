import { Link, useLocation, useNavigate } from "react-router-dom";
import { Target, Wallet } from "lucide-react";
import { useTheme } from "../context/ThemeContext.js";
import { useAuth } from "../context/AuthContext.js";
import { useState, useEffect, ReactNode } from "react";
import { Notification } from "../types/index.js";
import { getAuthHeaders, getStoredToken } from "../utils/authHeaders.js";

interface NavItem {
  path: string;
  label: ReactNode;
  icon?: ReactNode;
}

export default function Navbar() {
  const location = useLocation();
  const navigate = useNavigate();
  const { theme, toggleTheme } = useTheme();
  const { user, logout } = useAuth();
  const [isScrolled, setIsScrolled] = useState(false);
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [hasUnreadNotifications, setHasUnreadNotifications] = useState(false);

  const handleLogout = () => {
    logout();
    navigate("/login");
  };

  // Handle scroll effect
  useEffect(() => {
    const handleScroll = () => {
      setIsScrolled(window.scrollY > 20);
    };

    window.addEventListener("scroll", handleScroll);
    return () => window.removeEventListener("scroll", handleScroll);
  }, []);

  useEffect(() => {
    setIsMobileMenuOpen(false);
  }, [user, location.pathname]);

  useEffect(() => {
    const fetchNotifications = async () => {
      if (!user?.id || !getStoredToken()) {
        setHasUnreadNotifications(false);
        return;
      }
      try {
        const res = await fetch(`/api/notifications/user/${user.id}`, {
          headers: getAuthHeaders(false),
        });
        if (res.ok) {
          const data: Notification[] = await res.json();
          setHasUnreadNotifications(data.some((n) => !n.read));
        }
      } catch {
        setHasUnreadNotifications(false);
      }
    };
    fetchNotifications();
  }, [user?.id]);

  const isActive = (path: string) => location.pathname === path;

  // Check if user is admin
  const isAdmin = user?.email === "victortobi2000@gmail.com";

  const authenticatedNavItems: NavItem[] = [
    { path: "/dashboard", label: "Dashboard" },
    { path: "/transactions", label: "Transactions" },
    {
      path: "/budgets",
      label: "Spending Plan",
      icon: <Wallet className="w-4 h-4 shrink-0" aria-hidden="true" />,
    },
    {
      path: "/goals-bills",
      label: "Goals & Bills",
      icon: <Target className="w-4 h-4 shrink-0" aria-hidden="true" />,
    },
    { path: "/analytics", label: "Analytics" },
    {
      path: "/notifications",
      label: (
        <span className="relative">
          Notifications
          {hasUnreadNotifications && (
            <span className="absolute -top-2 -right-3 inline-block w-2 h-2 bg-red-600 rounded-full"></span>
          )}
        </span>
      ),
    },
    { path: "/subscriptions", label: "Subscription" },
    { path: "/settings", label: "Settings" },
    // Add admin link only for admin users
    ...(isAdmin ? [{ path: "/admin", label: "Admin" }] : []),
  ];

  const publicNavItems: NavItem[] = [
    { path: "/", label: "Home" },
    { path: "/about", label: "About" },
  ];

  const navItems = user ? authenticatedNavItems : publicNavItems;

  return (
    <nav
      className={`fixed top-0 left-0 right-0 z-50 transition-all duration-300 ${
        isScrolled
          ? "bg-white/95 dark:bg-gray-800/95 backdrop-blur-sm shadow-lg"
          : "bg-white dark:bg-gray-800"
      }`}
    >
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex justify-between h-16 items-center">
          {/* Logo and Desktop Navigation */}
          <div className="flex items-center min-w-0">
            <div className="flex-shrink-0 flex items-center">
              <Link
                to={user ? "/dashboard" : "/"}
                className="flex items-center gap-2 text-xl font-bold text-indigo-600 dark:text-indigo-400 hover:text-indigo-700 dark:hover:text-indigo-300 transition-colors"
              >
                <img
                  src="/logo.svg"
                  alt="Expense Tracker Logo"
                  className="h-12 w-12 sm:h-14 sm:w-14 mr-1 shrink-0"
                />
                <span className="hidden sm:inline lg:hidden xl:inline whitespace-nowrap">
                  Expense Tracker
                </span>
              </Link>
            </div>
            <div className="hidden lg:ml-4 xl:ml-5 lg:flex lg:items-center lg:space-x-3 xl:space-x-4">
              {navItems.map((item) => (
                <Link
                  key={item.path}
                  to={item.path}
                  className={`inline-flex items-center gap-1.5 whitespace-nowrap px-1 pt-1 border-b-2 text-xs lg:text-sm font-medium transition-colors ${
                    isActive(item.path)
                      ? "border-indigo-500 text-gray-900 dark:text-white"
                      : "border-transparent text-gray-500 dark:text-gray-300 hover:border-gray-300 dark:hover:border-gray-600 hover:text-gray-700 dark:hover:text-gray-200"
                  } ${
                    item.path === "/admin"
                      ? "text-red-600 dark:text-red-400 hover:text-red-700 dark:hover:text-red-300"
                      : ""
                  }`}
                >
                  {item.icon}
                  {item.label}
                </Link>
              ))}
            </div>
          </div>

          {/* Right side buttons */}
          <div className="flex items-center space-x-3 sm:space-x-4 shrink-0">
            <button
              onClick={toggleTheme}
              aria-label="Toggle theme"
              className="p-2 rounded-md text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200"
            >
              {theme === "dark" ? "🌞" : "🌙"}
            </button>
            {user ? (
              <button
                onClick={handleLogout}
                className="px-4 py-2 text-sm font-medium text-white bg-indigo-600 hover:bg-indigo-700 rounded-md transition-colors hidden lg:block"
              >
                Logout
              </button>
            ) : (
              <div className="flex space-x-3 sm:space-x-4">
                <Link
                  to="/login"
                  className="px-3 sm:px-4 py-2 text-sm font-medium text-indigo-600 hover:text-indigo-700 dark:text-indigo-400 dark:hover:text-indigo-300"
                >
                  Login
                </Link>
                <Link
                  to="/register"
                  className="px-3 sm:px-4 py-2 text-sm font-medium text-white bg-indigo-600 hover:bg-indigo-700 rounded-md transition-colors"
                >
                  Sign Up
                </Link>
              </div>
            )}
            {/* Hamburger menu only for logged-in users */}
            {user && (
              <button
                onClick={() => setIsMobileMenuOpen(!isMobileMenuOpen)}
                className="lg:hidden p-2.5 rounded-md text-2xl text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                aria-label={isMobileMenuOpen ? "Close menu" : "Open menu"}
                aria-expanded={isMobileMenuOpen}
              >
                {isMobileMenuOpen ? "✕" : "☰"}
              </button>
            )}
          </div>
        </div>
      </div>
      {/* Mobile / tablet menu: only show if user is logged in */}
      {user && isMobileMenuOpen && (
        <div className="lg:hidden bg-white dark:bg-gray-800 shadow-lg border-t border-gray-200 dark:border-gray-700 max-h-[calc(100vh-4rem)] overflow-y-auto">
          <div className="px-4 pt-3 pb-5 space-y-1.5">
            {navItems.map((item) => (
              <Link
                key={item.path}
                to={item.path}
                onClick={() => setIsMobileMenuOpen(false)}
                className={`flex items-center gap-2.5 px-4 py-2.5 rounded-lg text-base font-medium transition-colors ${
                  isActive(item.path)
                    ? "bg-indigo-50 dark:bg-indigo-900/20 text-indigo-700 dark:text-indigo-400"
                    : "text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700 hover:text-indigo-700 dark:hover:text-indigo-300"
                } ${
                  item.path === "/admin"
                    ? "text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-900/20"
                    : ""
                }`}
              >
                {item.icon}
                {item.label}
              </Link>
            ))}
            <button
              onClick={handleLogout}
              className="w-full mt-2 px-4 py-2.5 text-base font-medium text-white bg-indigo-600 hover:bg-indigo-700 rounded-lg transition-colors"
            >
              Logout
            </button>
          </div>
        </div>
      )}
    </nav>
  );
}
