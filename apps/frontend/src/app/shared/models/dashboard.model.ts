export interface StatCard {
  title: string;
  value: number | string;
  change?: number;
  changeLabel?: string;
  icon: string;
  iconColor?: string;
  route?: string;
}

export interface ParkingRecord {
  id?: string;
  vehicle: string;
  ownerInitials: string;
  ownerColor: string;
  ownerName: string;
  slot: string;
  time: string;
  status: 'Parked' | 'Exited' | 'Pending';
  type?: 'Monthly' | 'Daily' | 'Entry';
  entryToday?: boolean;
  exitToday?: boolean;
}

export interface ActivityItem {
  id: string;
  kind?: 'in' | 'out' | 'subscription' | 'renew';
  icon: string;
  iconColor: string;
  message: string;
  timeAgo: string;
}

export interface ParkingStatusData {
  total: number;
  occupied: number;
  available: number;
  maintenance: number;
  reserved: number;
  occupancyPercent: number;
}
