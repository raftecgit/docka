import { getTranslations } from 'next-intl/server';
import type { Me } from '@docka/shared';
import MainNav from './MainNav';
import LanguageSwitcher from './LanguageSwitcher';
import UserMenu from './UserMenu';
import NotificationBell from './NotificationBell';

export default async function AppHeader({ me }: { me: Me }) {
  const t = await getTranslations();
  const roleLabel = me.role ? (t.has(`roles.${me.role.code}`) ? t(`roles.${me.role.code}`) : me.role.name) : '';
  return (
    <header className="app-header">
      <div className="app-header__left">
        <span className="brand">Docka</span>
        <MainNav permissions={me.permissions} />
      </div>
      <div className="app-header__right">
        <LanguageSwitcher persist />
        <NotificationBell />
        <UserMenu
          name={me.user.name}
          email={me.user.email}
          tenant={me.tenant.name}
          facility={me.facility ? `${me.facility.code} · ${me.facility.name}` : null}
          role={roleLabel}
          canSwitch={me.canSwitch}
        />
      </div>
    </header>
  );
}
