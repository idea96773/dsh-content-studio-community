import { StudioSettingsPage, type StudioSettingsSection } from './StudioSettingsPage';

export function AccountModelSettings({ initialSection = 'llm' }: { initialSection?: StudioSettingsSection }) {
  return <StudioSettingsPage initialSection={initialSection} />;
}
