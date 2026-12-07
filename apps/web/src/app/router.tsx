import { createBrowserRouter, Navigate } from 'react-router-dom';
import { CatalogPage } from '../features/catalog/CatalogPage';
import { BotPage } from '../features/bot/BotPage';
import { ContactDetailPage, ContactsPage } from '../features/contacts/ContactsPage';
import { DashboardPage } from '../features/dashboard/DashboardPage';
import { FinancePage } from '../features/finance/FinancePage';
import { InvestmentsPage } from '../features/investments/InvestmentsPage';
import { InvestmentDetailPage } from '../features/investments/InvestmentDetailPage';
import { InvestmentTypePage } from '../features/investments/InvestmentTypePage';
import { MorePage } from '../features/more/MorePage';
import { OrderDetailPage } from '../features/orders/OrderDetailPage';
import { CardOrderFormPage, OrderForm } from '../features/orders/OrderForm';
import {
  CardsOrdersPage,
  LegacyOrdersRedirect,
  TopUpOrdersPage,
} from '../features/orders/OrdersPage';
import { SettingsPage } from '../features/settings/SettingsPage';
import { StockPage } from '../features/stock/StockPage';
import { WalletPage } from '../features/wallets/WalletPage';
import { ExchangePage } from '../features/wallets/ExchangePage';
import { TotalCapitalPage } from '../features/capital/TotalCapitalPage';
import { EntryModePage } from '../features/entry-mode/EntryModePage';
import { ManagedAccountsPage } from '../features/managed-accounts/ManagedAccountsPage';
import { NotFoundPage, Root, RouteErrorPage } from './gate';
import { AppShell } from './shell/AppShell';

export const router = createBrowserRouter([
  {
    path: '/',
    element: <Root />,
    errorElement: <RouteErrorPage />,
    children: [
      { path: 'entry-mode', element: <EntryModePage /> },
      {
        element: <AppShell />,
        children: [
          { index: true, element: <DashboardPage /> },
          { path: 'cards', element: <CardsOrdersPage /> },
          { path: 'cards/new', element: <CardOrderFormPage /> },
          { path: 'cards/:orderId', element: <OrderDetailPage /> },
          { path: 'topups', element: <TopUpOrdersPage /> },
          { path: 'topups/new', element: <OrderForm kind="TopUp" /> },
          { path: 'topups/:orderId', element: <OrderDetailPage /> },
          { path: 'orders', element: <LegacyOrdersRedirect /> },
          { path: 'orders/:orderId', element: <OrderDetailPage /> },
          { path: 'stock', element: <StockPage /> },
          { path: 'finance', element: <FinancePage /> },
          { path: 'investments', element: <InvestmentsPage /> },
          { path: 'investments/type/:type', element: <InvestmentTypePage /> },
          { path: 'investments/:investmentId', element: <InvestmentDetailPage /> },
          { path: 'wallets/huawei', element: <WalletPage key="HUAWEI" asset="HUAWEI" /> },
          { path: 'wallets/yuan', element: <WalletPage key="CNY" asset="CNY" /> },
          { path: 'exchange', element: <ExchangePage /> },
          { path: 'capital', element: <TotalCapitalPage /> },
          { path: 'accounts', element: <ManagedAccountsPage /> },
          { path: 'more', element: <MorePage /> },
          { path: 'settings', element: <SettingsPage /> },
          { path: 'catalog', element: <CatalogPage /> },
          { path: 'bot', element: <BotPage /> },
          { path: 'contacts', element: <ContactsPage /> },
          { path: 'contacts/:contactId', element: <ContactDetailPage /> },
          { path: 'reports', element: <Navigate to="/" replace /> },
          { path: '*', element: <NotFoundPage /> },
        ],
      },
    ],
  },
]);
