export type VehicleType = 'Car' | 'Bike' | 'Bus' | 'Cycle' | 'Other';
export type OtherVehicleType = 'Truck' | 'Pickup' | 'Microbus' | 'CNG' | 'Ambulance' | 'Van';
export type PackageType = 'Daily' | 'Monthly';
export type PaymentMethod = 'Cash' | 'bKash' | 'Nagad' | 'Rocket';

export function paymentMethodLabel(method?: string | null): string {
  return method || 'Cash';
}
export type RegistrationStatus = 'Pending' | 'Approved' | 'Rejected' | 'Active' | 'Upcoming' | 'Expired' | 'Exited' | 'Cancelled';

export interface VehicleRegistration {
  id: string;
  serialNo: number;
  listSl?: number;
  token: string;
  qrCodeUrl?: string;

  customerName: string;
  mobileNumber: string;
  vehicleNumber: string;
  vehicleType: VehicleType;
  otherTypeDetail?: OtherVehicleType | string;
  vehicleModel?: string;

  packageType: PackageType;
  durationMonths?: number;
  startDate?: string;
  endDate?: string;

  amount: number;
  paymentMethod: PaymentMethod;
  transactionId?: string;
  paymentStatus: 'Paid' | 'Unpaid';
  registrationStatus: RegistrationStatus;

  assignedSlot?: string;
  assignedFloorName?: string;
  assignedZoneName?: string;
  createdAt: string;
  expiredAt?: string;
  approvedBy?: string;
}
