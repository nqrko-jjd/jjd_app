import type { Metadata } from 'next';
import './globals.css';
import './profile-refinement.css';
import { AuthProvider } from '@/lib/auth';

export const metadata: Metadata = {
  title: 'JJD Consult',
  description: 'Maintenance, rénovation et gestion de projets à Bruxelles et dans le Brabant wallon.',
};

const ERROR_REPORTER = `(function(){var sent=0;function send(m,st){if(sent>5)return;sent++;try{var x=new XMLHttpRequest();x.open('POST','/jjd-api/api/client-errors',true);x.setRequestHeader('Content-Type','application/json');x.send(JSON.stringify({url:location.href,message:String(m||''),stack:String(st||'')}));}catch(e){}}window.addEventListener('error',function(e){send(e.message,e.error&&e.error.stack);});window.addEventListener('unhandledrejection',function(e){var r=e.reason;send('unhandledrejection: '+(r&&r.message||r),r&&r.stack);});})();`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="fr">
      <head>
        {/* remonte au serveur les erreurs JS des appareils qu'on n'a pas sous la main (écran interactif, vieille tablette) — écrit en ES5 exprès */}
        <script dangerouslySetInnerHTML={{ __html: ERROR_REPORTER }} />
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          rel="stylesheet"
          href="https://fonts.googleapis.com/css2?family=Fraunces:ital,opsz,wght@0,9..144,400;0,9..144,500;0,9..144,600;1,9..144,400;1,9..144,500&family=IBM+Plex+Mono:wght@400;500&family=Inter:wght@400;500;600;700&family=Manrope:wght@400..800&family=DM+Sans:wght@400;500;600;700;800&family=Lato:wght@400;600;700&display=swap"
        />
      </head>
      <body>
        <AuthProvider>{children}</AuthProvider>
      </body>
    </html>
  );
}
