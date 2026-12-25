import {
  Building2,
  ClipboardList,
  MessageCircle,
  Receipt,
  type LucideIcon,
} from "lucide-react";

export interface SettingsSection {
  key: string;
  label: string;
  href: string;
  icon: LucideIcon;
}

export const settingsSections: SettingsSection[] = [
  {
    key: "general",
    label: "General",
    href: "/settings/general",
    icon: Building2,
  },
  {
    key: "invoicing",
    label: "Facturación y recibos",
    href: "/settings/invoicing",
    icon: Receipt,
  },
  {
    key: "purchase-orders",
    label: "Órdenes de compra",
    href: "/settings/purchase-orders",
    icon: ClipboardList,
  },
  {
    key: "whatsapp",
    label: "WhatsApp",
    href: "/settings/whatsapp",
    icon: MessageCircle,
  },
];
