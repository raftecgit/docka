import { Controller, Get, Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { AllErrorsFilter } from './common/errors';
import { Public, SessionGuard } from './common/context';
import { I18nService } from './common/i18n.service';
import { TenantDb } from './db/tenant-db.service';
import { AuthDb } from './db/auth-db.service';
import { AuthService } from './auth/auth.service';
import { AuthController } from './auth/auth.controller';
import { CompaniesController } from './companies/companies.controller';
import { DriversController } from './drivers/drivers.controller';
import { VehiclesController } from './vehicles/vehicles.controller';
import { LogsController } from './logs/logs.controller';
import { FileStorage } from './common/storage';
import { UsersController } from './users/users.controller';
import { RolesController } from './roles/roles.controller';
import { FacilitiesController } from './facilities/facilities.controller';
import { CatalogController } from './catalog/catalog.controller';
import { VisitsController } from './visits/visits.controller';
import { SlotsController } from './slots/slots.controller';
import { AppointmentsController } from './appointments/appointments.controller';
import { GateController } from './gate/gate.controller';
import { DashboardController } from './dashboard/dashboard.controller';
import { BookingsController, VesselExportController } from './bookings/bookings.controller';
import { LiquidBulkController, VehicleYardController } from './operations/operations.controller';
import { DryBulkController } from './operations/drybulk.controller';
import { RailController } from './rail/rail.controller';
import { PortalController } from './portal/portal.controller';
import { ReportsController } from './reports/reports.controller';
import { WarehouseController } from './warehouse/warehouse.controller';
import { IntegrationsController } from './integrations/integrations.controller';
import { IntegrationsService } from './integrations/integrations.service';
import { SecurityPolicyController } from './security/security-policy.controller';
import { PortalUsersController } from './portal/portal-users.controller';
import { NotificationsController } from './notifications/notifications.controller';
import { NotificationDispatcher } from './notifications/dispatcher';
import { MailService } from './notifications/mail';
import { WebPushService } from './notifications/web-push';
import { DriverController } from './driver/driver.controller';
import { LayoutController } from './warehouse/layout.controller';
import { NcmController } from './ncm/ncm.controller';
import { ExternalController } from './external/external.controller';
import { CustomsDocsController } from './external/customs-docs.controller';
import { SavDocsController } from './sav/sav-docs.controller';
import { SavReleaseController } from './sav/sav-release.controller';
import { RequestsController } from './requests/requests.controller';
import { FinanceController } from './finance/finance.controller';
import { PartnerOpsController } from './external/partner-ops.controller';
import { RoroController } from './roro/roro.controller';
import { ManifestController } from './roro/manifest.controller';
import { RampController } from './roro/ramp.controller';
import { YardController } from './roro/yard.controller';
import { SurveyController } from './roro/survey.controller';
import { HoldsController } from './roro/holds.controller';
import { CarrierController } from './roro/carrier.controller';
import { ServicesController, SupportController } from './roro/services.controller';
import { BillingApiController, BillingController } from './roro/billing.controller';
import { BillingImporter } from './finance/billing-import';
import { DriverAuthService } from './driver/driver-auth.service';

@Controller('health')
class HealthController {
  @Public()
  @Get()
  health() {
    return { ok: true };
  }
}

@Module({
  controllers: [HealthController, AuthController, CompaniesController, DriversController, VehiclesController, LogsController, UsersController, RolesController, FacilitiesController, CatalogController, SecurityPolicyController, VisitsController, SlotsController, AppointmentsController, GateController, DashboardController, VesselExportController, BookingsController, IntegrationsController, WarehouseController, VehicleYardController, LiquidBulkController, DryBulkController, RailController, PortalController, PortalUsersController, ReportsController, NotificationsController, DriverController, LayoutController, NcmController, ExternalController, CustomsDocsController, SavDocsController, SavReleaseController, RequestsController, FinanceController, PartnerOpsController, ManifestController, RampController, YardController, SurveyController, HoldsController, CarrierController, ServicesController, SupportController, BillingController, BillingApiController, RoroController],
  providers: [
    I18nService,
    TenantDb,
    AuthDb,
    AuthService,
    FileStorage,
    BillingImporter,
    IntegrationsService,
    MailService,
    WebPushService,
    NotificationDispatcher,
    DriverAuthService,
    { provide: APP_GUARD, useClass: SessionGuard },
    { provide: APP_FILTER, useClass: AllErrorsFilter },
  ],
})
export class AppModule {}
