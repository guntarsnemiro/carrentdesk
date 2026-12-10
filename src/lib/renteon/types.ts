/** Subset of the Renteon Aggregator API models we use. Field names match the API. */

export type RenteonOffice = {
  OfficeCode: string;
  OfficeId: number;
  LocationCode: string;
  Address: string | null;
  Town: string | null;
  PostalCode: string | null;
  Latitude: number | null;
  Longitude: number | null;
  ConnectorId: number;
  IsPickupOffice: boolean;
  IsDropOffOffice: boolean;
  IsMeetAndGreetLocation: boolean;
  OfficePickupInstructions: string | null;
  OfficeDropOffInstructions: string | null;
  LocationType: string | null;
  Tel: string | null;
  Email: string | null;
};

export type RenteonAvailableService = {
  Code: string;
  AdditionalCode: string | null;
  Name: string;
  ServiceId: number;
  ServiceGroupName: string | null;
  Description: string | null;
  DescriptionWeb: string | null;
  MaximumQuantity: number | null;
  Amount: number;
  IsOneTimePayment: boolean;
  DurationMeasuringUnitId: number | null;
  InsuranceFranchiseAmount: number | null;
  InsuranceDepositAmount: number | null;
};

export type RenteonAvailability = {
  Provider: string;
  ConnectorId: number;
  CarCategory: string;
  Prepaid: boolean;
  ModelName: string | null;
  Amount: number;
  CarRentalAmount: number;
  Currency: string;
  PricelistId: number;
  PricelistCode: string;
  PriceDate: string;
  IsOnRequest: boolean;
  PickupOfficeId: number;
  PickupOffice: RenteonOffice | null;
  DropOffOfficeId: number;
  DropOffOffice: RenteonOffice | null;
  PickupDate: string;
  DropOffDate: string;
  CarModelImageURL: string | null;
  BigBagsCapacity: number | null;
  SmallBagsCapacity: number | null;
  PassengerCapacity: number | null;
  NumberOfDoors: number | null;
  MinimumDriverAge: number | null;
  YoungDriverAgeFrom: number | null;
  YoungDriverAgeTo: number | null;
  DepositAmount: number | null;
  ExcessAmount: number | null;
  DepositCurrency: string | null;
  AvailableServices: RenteonAvailableService[] | null;
};

export type RenteonAvailabilityRequest = {
  Prepaid: boolean;
  IncludeOnRequest: boolean;
  Providers?: { Code: string }[];
  CarCategories?: string[];
  PickupLocation: string;
  DropOffLocation: string;
  /** Office-local time without zone, e.g. 2027-02-15T10:00:00 */
  PickupDate: string;
  DropOffDate: string;
  Currency: string;
  Drivers?: { DriverAge?: number }[];
};

export type RenteonDriver = {
  Name?: string;
  Surname?: string;
  Email?: string;
  Phone?: string;
  DriverAge?: number;
  DriversLicenseNumber?: string;
  PassportNumber?: string;
  IdentityCardNumber?: string;
};

export type RenteonBookingService = {
  ServiceId: number;
  Quantity?: number;
  IsSelected?: boolean;
  Code?: string;
  AdditionalCode?: string | null;
  Name?: string;
  IsMandatory?: boolean;
};

export type RenteonCreateRequest = {
  ConnectorId: number;
  CarCategory: string;
  PickupOfficeId: number;
  DropOffOfficeId: number;
  PickupDate: string;
  DropOffDate: string;
  PricelistId: number;
  Currency: string;
  Prepaid: boolean;
  VoucherNumber?: string;
  PriceDate?: string;
  Drivers?: RenteonDriver[];
};

/** Unsaved/saved booking. Kept loose: we pass it back to calculate/save as returned. */
export type RenteonBooking = {
  Id?: number | null;
  Number?: string | null;
  RowVersion?: string | null;
  ConnectorId: number;
  Provider?: string;
  IsCancelled?: boolean;
  CarCategory: string;
  Total?: number;
  Currency?: string;
  ClientName?: string;
  ClientEmail?: string;
  ClientPhone?: string;
  VoucherNumber?: string;
  FlightNumber?: string;
  Remark?: string;
  Services?: RenteonBookingService[];
  Drivers?: RenteonDriver[];
  [key: string]: unknown;
};

export type RenteonBookingListItem = {
  Number: string;
  ConnectorId: number;
  Provider: string;
  IsCancelled: boolean;
  CancellationDate: string | null;
  VoucherNumber: string | null;
  PickupDate: string;
  DropOffDate: string;
  Total: number | null;
};

export type RenteonProviderSetup = {
  Code: string;
  Name: string;
  Offices: RenteonOffice[];
  CarCategories: { Code: string; Name?: string | null }[];
  TermsAndConditions?: unknown;
};
