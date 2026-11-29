import { HubDashboard } from "@/components/HubDashboard";
import { RISK_DISCLOSURE } from "@/lib/compliance/risk-disclosure";

export default function HomePage() {
  return <HubDashboard riskDisclosure={RISK_DISCLOSURE} />;
}
