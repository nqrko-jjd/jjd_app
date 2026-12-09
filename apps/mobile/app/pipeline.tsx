/** Pipeline commerciale (accès bureau depuis « Plus »). */
import { Stack } from 'expo-router';
import { Pipeline } from '@/lib/crm';
import { tr } from '@/lib/i18n';

export default function PipelineScreen() {
  return (
    <>
      <Stack.Screen options={{ title: 'Pipeline', headerBackTitle: tr('Retour') }} />
      <Pipeline />
    </>
  );
}
