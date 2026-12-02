import { useState, useEffect, useMemo } from "react";
import { useNavigate, Link } from "react-router-dom";
import { useAuth } from "../context/AuthContext";
import { useTransactions } from "../context/TransactionContext";
import { FaPlus } from "react-icons/fa";
import { Notification } from "../types/index.js";
import TransactionForm from "./TransactionForm";
import { getAuthHeaders, getStoredToken } from "../utils/authHeaders.js";
import { convertTotalsWithRate, convertWithRate } from "../utils/financial.js";

export const Dashboard = () => {
  const navigate = useNavigate();
  const { user, logout } = useAuth();
  const {
    transactions,
    loading,
    error,
    totals,
    dailyTotals,
    monthlyTotals,
    currency,
    setCurrency,
    exchangeRate,
  } = useTransactions();
  const [showModal, setShowModal] = useState(false);
  const [userStatus, setUserStatus] = useState<{ active: boolean } | null>(
    null
  );
  const [checkingStatus, setCheckingStatus] = useState(true);

  const convertedAmounts = useMemo(
    () => convertTotalsWithRate(totals, exchangeRate),
    [totals, exchangeRate]
  );

  const convertedDailyAmounts = useMemo(
    () => convertTotalsWithRate(dailyTotals, exchangeRate),
    [dailyTotals, exchangeRate]
  );

  const convertedMonthlyAmounts = useMemo(
    () => convertTotalsWithRate(monthlyTotals, exchangeRate),
    [monthlyTotals, exchangeRate]
  );

  // Notification state for blocked users
  const [notificationMessage, setNotificationMessage] = useState("");
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [notifLoading, setNotifLoading] = useState(false);
  const [notifError, setNotifError] = useState<string | null>(null);
  const [notifSuccess, setNotifSuccess] = useState<string | null>(null);

  // Check user status
  const checkUserStatus = async () => {
    try {
      const token = user?.token || getStoredToken();

      if (!token) {
        setUserStatus({ active: true }); // Default to active if no token
        return;
      }

      const response = await fetch(`/api/admin/users/${user?.id}/status`, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
      });

      if (response.ok) {
        const data = await response.json();
        setUserStatus(data);
      } else {
        setUserStatus({ active: true });
      }
    } catch (error) {
      console.error("Error checking user status:", error);
      setUserStatus({ active: true });
    } finally {
      setCheckingStatus(false);
    }
  };

  useEffect(() => {
    if (!user) {
      navigate("/login");
    } else {
      checkUserStatus();
    }
  }, [user, navigate]);

  useEffect(() => {
    if (userStatus && userStatus.active === false) {
      logout();
      navigate("/login");
    }
  }, [userStatus, logout, navigate]);

  // Fetch notifications for blocked user
  useEffect(() => {
    if (user && userStatus && !userStatus.active) {
      setNotifLoading(true);
      fetch(`/api/notifications/user/${user.id}`, {
        headers: getAuthHeaders(false),
      })
        .then((res) => (res.ok ? res.json() : []))
        .then((data) => setNotifications(Array.isArray(data) ? data : []))
        .catch(() => setNotifications([]))
        .finally(() => setNotifLoading(false));
    }
  }, [user, userStatus]);

  // Handle notification form submit
  const handleNotificationSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setNotifLoading(true);
    setNotifError(null);
    setNotifSuccess(null);
    try {
      const res = await fetch("/api/notifications", {
        method: "POST",
        headers: getAuthHeaders(true),
        body: JSON.stringify({
          user_id: Number(user?.id),
          message: notificationMessage,
        }),
      });
      if (!res.ok) throw new Error("Failed to send notification");
      setNotifSuccess("Message sent to admin.");
      setNotificationMessage("");
      fetch(`/api/notifications/user/${user?.id}`, {
        headers: getAuthHeaders(false),
      })
        .then((notifRes) => (notifRes.ok ? notifRes.json() : []))
        .then((data) => setNotifications(Array.isArray(data) ? data : []))
        .catch(() => {});
    } catch (err) {
      setNotifError("Failed to send message. Try again.");
    } finally {
      setNotifLoading(false);
    }
  };

  const getCurrencySymbol = (curr: string) => {
    switch (curr) {
      case "USD":
        return "$";
      case "EUR":
        return "€";
      case "GBP":
        return "£";
      default:
        return "₦";
    }
  };

  if (checkingStatus) {
    return (
      <div className="min-h-screen bg-gray-50 dark:bg-cadence-bg pt-16">
        <div className="flex items-center justify-center min-h-[400px]">
          <div className="animate-spin rounded-full h-12 w-12 border-t-2 border-b-2 border-cyan-500"></div>
        </div>
      </div>
    );
  }

  // Blocked user view
  if (userStatus && !userStatus.active) {
    return (
      <div className="min-h-screen bg-gray-50 dark:bg-cadence-bg pt-16 flex flex-col items-center justify-center">
        <div className="bg-white dark:bg-[#111827] border border-gray-200 dark:border-gray-800 rounded-2xl shadow-xl p-8 max-w-md w-full mt-12">
          <h2 className="text-2xl font-bold text-red-600 mb-4 text-center">
            Account Suspended
          </h2>
          <p className="mb-6 text-gray-700 dark:text-gray-300 text-center text-sm">
            Your account has been blocked. If you believe this is a mistake, you
            can send a message to the admin below.
          </p>
          <form onSubmit={handleNotificationSubmit} className="mb-4">
            <textarea
              className="w-full p-3 border border-gray-300 dark:border-gray-700 rounded-xl mb-3 bg-gray-50 dark:bg-gray-800 text-gray-900 dark:text-white text-sm focus:outline-none focus:ring-2 focus:ring-cyan-500"
              rows={3}
              placeholder="Type your message to admin..."
              value={notificationMessage}
              onChange={(e) => setNotificationMessage(e.target.value)}
              required
              disabled={notifLoading}
            />
            <button
              type="submit"
              className="w-full bg-cyan-600 hover:bg-cyan-700 text-white font-medium py-2.5 rounded-xl transition-colors shadow-sm"
              disabled={notifLoading || !notificationMessage.trim()}
            >
              {notifLoading ? "Sending..." : "Send Message"}
            </button>
            {notifError && (
              <div className="text-red-500 mt-2 text-center text-sm">{notifError}</div>
            )}
            {notifSuccess && (
              <div className="text-emerald-600 mt-2 text-center text-sm">
                {notifSuccess}
              </div>
            )}
          </form>
          <div>
            <h3 className="text-md font-semibold mb-2 text-gray-900 dark:text-white">
              Your Messages & Admin Replies
            </h3>
            {notifLoading ? (
              <div className="text-sm text-gray-500">Loading...</div>
            ) : notifications.length === 0 ? (
              <div className="text-sm text-gray-500">No messages yet.</div>
            ) : (
              <ul className="space-y-3">
                {notifications.map((notif) => (
                  <li
                    key={notif.id}
                    className="border border-gray-200 dark:border-gray-700 rounded-xl p-3 bg-gray-50 dark:bg-gray-800 text-sm"
                  >
                    <div className="mb-1 text-gray-800 dark:text-gray-200">
                      <span className="font-semibold">You:</span>{" "}
                      {notif.message}
                    </div>
                    {notif.reply && (
                      <div className="mt-1 text-emerald-700 dark:text-emerald-400">
                        <span className="font-semibold">Admin reply:</span>{" "}
                        {notif.reply}
                      </div>
                    )}
                    <div className="text-xs text-gray-400 mt-1">
                      Sent: {new Date(notif.created_at).toLocaleString()}
                      {notif.replied_at && (
                        <span>
                          {" "}
                          | Replied:{" "}
                          {new Date(notif.replied_at).toLocaleString()}
                        </span>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-gray-50 dark:bg-cadence-bg pt-16 flex items-center justify-center">
        <div className="animate-spin rounded-full h-12 w-12 border-t-2 border-b-2 border-cyan-500"></div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="min-h-screen bg-gray-50 dark:bg-cadence-bg pt-16 flex items-center justify-center">
        <div className="text-center text-red-500 p-4 bg-white dark:bg-[#111827] rounded-2xl shadow">{error}</div>
      </div>
    );
  }

  const safeToSpend = convertedMonthlyAmounts.balance;

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-cadence-bg pt-16 transition-colors duration-200">
      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        
        {/* Header & Controls */}
        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 mb-8">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-cyan-500/10 dark:bg-cyan-500/20 flex items-center justify-center text-cyan-600 dark:text-cyan-400 font-bold text-lg">
              {user?.name ? user.name.charAt(0).toUpperCase() : "U"}
            </div>
            <div>
              <h1 className="text-xl sm:text-2xl font-bold text-gray-900 dark:text-white tracking-tight">
                Welcome back, {user?.name}
              </h1>
              <p className="text-sm text-gray-500 dark:text-gray-400">
                Here is your financial overview for this month.
              </p>
            </div>
          </div>
          
          <div className="flex items-center gap-3 w-full sm:w-auto justify-between sm:justify-end">
            <select
              value={currency}
              onChange={(e) => setCurrency(e.target.value)}
              aria-label="Select currency"
              className="px-3.5 py-2 bg-white dark:bg-[#111827] border border-gray-300 dark:border-gray-700 rounded-xl text-sm font-medium text-gray-700 dark:text-gray-200 focus:outline-none focus:ring-2 focus:ring-cyan-500 shadow-sm transition-colors"
            >
              <option value="NGN">Naira (₦)</option>
              <option value="USD">US Dollar ($)</option>
              <option value="EUR">Euro (€)</option>
              <option value="GBP">British Pound (£)</option>
            </select>

            <button
              onClick={() => setShowModal(true)}
              className="flex items-center px-4 py-2.5 bg-cyan-600 hover:bg-cyan-700 text-white font-medium text-sm rounded-xl transition-colors shadow-sm"
            >
              <FaPlus className="mr-2" />
              Add Transaction
            </button>
          </div>
        </div>

        {/* Primary Financial Overview: Safe-to-Spend & Main Metrics */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 mb-8">
          
          {/* Safe-to-Spend Prominent Card */}
          <div className="lg:col-span-1 bg-gradient-to-br from-cyan-600 to-teal-700 dark:from-cyan-950/80 dark:to-teal-950/80 border border-cyan-500/30 rounded-2xl shadow-lg p-6 text-white flex flex-col justify-between relative overflow-hidden">
            <div className="absolute -right-6 -bottom-6 w-32 h-32 bg-white/10 rounded-full blur-2xl pointer-events-none"></div>
            <div>
              <div className="flex justify-between items-center mb-2">
                <span className="text-xs font-semibold uppercase tracking-wider text-cyan-100/80 bg-white/10 px-2.5 py-1 rounded-full">
                  Current Month
                </span>
                <span className="text-xs text-cyan-100/70">Recorded Cash Flow</span>
              </div>
              <h2 className="text-lg font-medium text-cyan-50">Safe-to-Spend</h2>
            </div>
            <div className="my-6">
              <p className={`text-4xl sm:text-5xl font-extrabold tracking-tight ${safeToSpend < 0 ? "text-rose-300" : "text-white"}`}>
                {getCurrencySymbol(currency)}
                {safeToSpend.toFixed(2)}
              </p>
              <p className="text-xs text-cyan-100/70 mt-2">
                Monthly Income minus Expenses & Savings
              </p>
            </div>
            <div className="text-xs text-cyan-100/80 pt-4 border-t border-white/15 flex justify-between">
              <span>Savings Rate:</span>
              <span className="font-semibold">
                {convertedMonthlyAmounts.income > 0 
                  ? ((convertedMonthlyAmounts.savings / convertedMonthlyAmounts.income) * 100).toFixed(1) 
                  : "0.0"}%
              </span>
            </div>
          </div>

          {/* Standard Overview Cards Grid */}
          <div className="lg:col-span-2 grid grid-cols-1 sm:grid-cols-2 gap-6">
            <div className="bg-white dark:bg-[#111827] border border-gray-200 dark:border-gray-800 rounded-2xl shadow-sm p-6 flex flex-col justify-between">
              <div>
                <p className="text-sm font-medium text-gray-500 dark:text-gray-400 mb-1">Total Balance</p>
                <h3 className="text-2xl sm:text-3xl font-bold text-gray-900 dark:text-white">
                  {getCurrencySymbol(currency)}
                  {convertedAmounts.balance.toFixed(2)}
                </h3>
              </div>
              <div className="mt-4 pt-4 border-t border-gray-100 dark:border-gray-800 text-xs text-gray-500 dark:text-gray-400">
                Overall Net Position across all records
              </div>
            </div>

            <div className="bg-white dark:bg-[#111827] border border-gray-200 dark:border-gray-800 rounded-2xl shadow-sm p-6 flex flex-col justify-between">
              <div>
                <p className="text-sm font-medium text-gray-500 dark:text-gray-400 mb-1">Total Income</p>
                <h3 className="text-2xl sm:text-3xl font-bold text-emerald-600 dark:text-emerald-400">
                  {getCurrencySymbol(currency)}
                  {convertedAmounts.income.toFixed(2)}
                </h3>
              </div>
              <div className="mt-4 pt-4 border-t border-gray-100 dark:border-gray-800 text-xs text-gray-500 dark:text-gray-400">
                Cumulative Inflows
              </div>
            </div>

            <div className="bg-white dark:bg-[#111827] border border-gray-200 dark:border-gray-800 rounded-2xl shadow-sm p-6 flex flex-col justify-between">
              <div>
                <p className="text-sm font-medium text-gray-500 dark:text-gray-400 mb-1">Total Expenses</p>
                <h3 className="text-2xl sm:text-3xl font-bold text-rose-600 dark:text-rose-400">
                  {getCurrencySymbol(currency)}
                  {convertedAmounts.expenses.toFixed(2)}
                </h3>
              </div>
              <div className="mt-4 pt-4 border-t border-gray-100 dark:border-gray-800 text-xs text-gray-500 dark:text-gray-400">
                Cumulative Outflows
              </div>
            </div>

            <div className="bg-white dark:bg-[#111827] border border-gray-200 dark:border-gray-800 rounded-2xl shadow-sm p-6 flex flex-col justify-between">
              <div>
                <p className="text-sm font-medium text-gray-500 dark:text-gray-400 mb-1">Total Savings</p>
                <h3 className="text-2xl sm:text-3xl font-bold text-cyan-600 dark:text-cyan-400">
                  {getCurrencySymbol(currency)}
                  {convertedAmounts.savings.toFixed(2)}
                </h3>
              </div>
              <div className="mt-4 pt-4 border-t border-gray-100 dark:border-gray-800 text-xs text-gray-500 dark:text-gray-400">
                Cumulative Savings Reserves
              </div>
            </div>
          </div>

        </div>

        {/* Financial Period Summaries (Today & This Month) */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-8 mb-8">
          
          {/* Today's Summary */}
          <div className="bg-white dark:bg-[#111827] border border-gray-200 dark:border-gray-800 rounded-2xl shadow-sm p-6">
            <h3 className="text-lg font-semibold text-gray-900 dark:text-white mb-4 flex items-center justify-between">
              <span>Today's Activity</span>
              <span className="text-xs font-normal text-gray-500 dark:text-gray-400 bg-gray-100 dark:bg-gray-800 px-2.5 py-1 rounded-full">
                {new Date().toLocaleDateString()}
              </span>
            </h3>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
              <div className="p-3 bg-gray-50 dark:bg-gray-800/50 rounded-xl">
                <p className="text-xs text-gray-500 dark:text-gray-400 mb-1">Income</p>
                <p className="text-base font-bold text-emerald-600 dark:text-emerald-400">
                  {getCurrencySymbol(currency)}
                  {convertedDailyAmounts.income.toFixed(2)}
                </p>
              </div>
              <div className="p-3 bg-gray-50 dark:bg-gray-800/50 rounded-xl">
                <p className="text-xs text-gray-500 dark:text-gray-400 mb-1">Expenses</p>
                <p className="text-base font-bold text-rose-600 dark:text-rose-400">
                  {getCurrencySymbol(currency)}
                  {convertedDailyAmounts.expenses.toFixed(2)}
                </p>
              </div>
              <div className="p-3 bg-gray-50 dark:bg-gray-800/50 rounded-xl">
                <p className="text-xs text-gray-500 dark:text-gray-400 mb-1">Savings</p>
                <p className="text-base font-bold text-cyan-600 dark:text-cyan-400">
                  {getCurrencySymbol(currency)}
                  {convertedDailyAmounts.savings.toFixed(2)}
                </p>
              </div>
              <div className="p-3 bg-gray-50 dark:bg-gray-800/50 rounded-xl">
                <p className="text-xs text-gray-500 dark:text-gray-400 mb-1">Net</p>
                <p className={`text-base font-bold ${convertedDailyAmounts.balance >= 0 ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400"}`}>
                  {getCurrencySymbol(currency)}
                  {convertedDailyAmounts.balance.toFixed(2)}
                </p>
              </div>
            </div>
          </div>

          {/* This Month's Summary */}
          <div className="bg-white dark:bg-[#111827] border border-gray-200 dark:border-gray-800 rounded-2xl shadow-sm p-6">
            <h3 className="text-lg font-semibold text-gray-900 dark:text-white mb-4 flex items-center justify-between">
              <span>This Month's Summary</span>
              <span className="text-xs font-normal text-gray-500 dark:text-gray-400 bg-gray-100 dark:bg-gray-800 px-2.5 py-1 rounded-full">
                {new Date().toLocaleString("default", { month: "long", year: "numeric" })}
              </span>
            </h3>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
              <div className="p-3 bg-gray-50 dark:bg-gray-800/50 rounded-xl">
                <p className="text-xs text-gray-500 dark:text-gray-400 mb-1">Income</p>
                <p className="text-base font-bold text-emerald-600 dark:text-emerald-400">
                  {getCurrencySymbol(currency)}
                  {convertedMonthlyAmounts.income.toFixed(2)}
                </p>
              </div>
              <div className="p-3 bg-gray-50 dark:bg-gray-800/50 rounded-xl">
                <p className="text-xs text-gray-500 dark:text-gray-400 mb-1">Expenses</p>
                <p className="text-base font-bold text-rose-600 dark:text-rose-400">
                  {getCurrencySymbol(currency)}
                  {convertedMonthlyAmounts.expenses.toFixed(2)}
                </p>
              </div>
              <div className="p-3 bg-gray-50 dark:bg-gray-800/50 rounded-xl">
                <p className="text-xs text-gray-500 dark:text-gray-400 mb-1">Savings</p>
                <p className="text-base font-bold text-cyan-600 dark:text-cyan-400">
                  {getCurrencySymbol(currency)}
                  {convertedMonthlyAmounts.savings.toFixed(2)}
                </p>
              </div>
              <div className="p-3 bg-gray-50 dark:bg-gray-800/50 rounded-xl">
                <p className="text-xs text-gray-500 dark:text-gray-400 mb-1">Net Balance</p>
                <p className={`text-base font-bold ${convertedMonthlyAmounts.balance >= 0 ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400"}`}>
                  {getCurrencySymbol(currency)}
                  {convertedMonthlyAmounts.balance.toFixed(2)}
                </p>
              </div>
            </div>
          </div>

        </div>

        {/* Limit Alerts Section */}
        {notifications.length > 0 && (
          <div className="mb-8">
            <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/50 rounded-2xl p-6 shadow-sm">
              <h2 className="text-lg font-bold text-amber-800 dark:text-amber-200 mb-3 flex items-center gap-2">
                <span>⚠️</span> Spending Limit Alerts
              </h2>
              <div className="space-y-3">
                {notifications.map((notification) => (
                  <div key={notification.id} className="p-3 bg-white/60 dark:bg-amber-900/10 rounded-xl border border-amber-200/60 dark:border-amber-800/40">
                    <p className="text-amber-900 dark:text-amber-200 text-sm font-medium">
                      {notification.message}
                    </p>
                    <p className="text-xs text-amber-600 dark:text-amber-400 mt-1">
                      {new Date(notification.created_at).toLocaleString()}
                    </p>
                  </div>
                ))}
              </div>
              <div className="mt-4 pt-3 border-t border-amber-200/60 dark:border-amber-800/40">
                <Link
                  to="/settings"
                  className="text-sm font-semibold text-amber-800 dark:text-amber-200 hover:underline inline-flex items-center gap-1"
                >
                  Manage your spending limits →
                </Link>
              </div>
            </div>
          </div>
        )}

        {/* Recent Transactions List */}
        <div className="bg-white dark:bg-[#111827] border border-gray-200 dark:border-gray-800 rounded-2xl shadow-sm overflow-hidden">
          <div className="px-6 py-5 border-b border-gray-200 dark:border-gray-800 flex justify-between items-center">
            <div>
              <h2 className="text-lg font-bold text-gray-900 dark:text-white">
                Recent Transactions
              </h2>
              <p className="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
                Latest financial entries across your account
              </p>
            </div>
            <button
              onClick={() => setShowModal(true)}
              className="hidden sm:flex items-center px-4 py-2 bg-cyan-600 hover:bg-cyan-700 text-white text-sm font-medium rounded-xl transition-colors shadow-sm"
            >
              <FaPlus className="mr-2" />
              Add Transaction
            </button>
          </div>
          
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-gray-200 dark:divide-gray-800">
              <thead className="bg-gray-50 dark:bg-gray-900/50">
                <tr>
                  <th className="px-6 py-3.5 text-left text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                    Description
                  </th>
                  <th className="px-6 py-3.5 text-left text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                    Amount
                  </th>
                  <th className="px-6 py-3.5 text-left text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                    Type
                  </th>
                  <th className="px-6 py-3.5 text-left text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                    Date
                  </th>
                </tr>
              </thead>
              <tbody className="bg-white dark:bg-[#111827] divide-y divide-gray-200 dark:divide-gray-800">
                {transactions.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-6 py-12 text-center text-gray-500 dark:text-gray-400">
                      No transactions recorded yet. Click "Add Transaction" to get started.
                    </td>
                  </tr>
                ) : (
                  transactions.slice(0, 10).map((transaction) => (
                    <tr
                      key={transaction.id}
                      className="hover:bg-gray-50/80 dark:hover:bg-gray-800/40 transition-colors"
                    >
                      <td className="px-6 py-4 whitespace-nowrap text-sm font-medium text-gray-900 dark:text-white">
                        {transaction.description}
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap text-sm font-semibold">
                        <span
                          className={
                            transaction.type === "income"
                              ? "text-emerald-600 dark:text-emerald-400"
                              : transaction.type === "savings"
                              ? "text-cyan-600 dark:text-cyan-400"
                              : "text-rose-600 dark:text-rose-400"
                          }
                        >
                          {transaction.type === "expense" ? "-" : "+"}
                          {getCurrencySymbol(currency)}
                          {convertWithRate(
                            Number(transaction.amount),
                            exchangeRate
                          ).toFixed(2)}
                        </span>
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap text-xs">
                        <span className={`px-2.5 py-1 rounded-full font-medium ${
                          transaction.type === "income"
                            ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                            : transaction.type === "savings"
                            ? "bg-cyan-100 text-cyan-800 dark:bg-cyan-950/60 dark:text-cyan-300"
                            : "bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300"
                        }`}>
                          {transaction.type}
                        </span>
                      </td>
                      <td className="px-6 py-4 whitespace-nowrap text-xs text-gray-500 dark:text-gray-400">
                        {transaction.date ? new Date(transaction.date).toLocaleDateString() : new Date(transaction.created_at).toLocaleDateString()}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

      </main>

      {/* Add Transaction Modal */}
      {showModal && <TransactionForm onClose={() => setShowModal(false)} />}
    </div>
  );
};
