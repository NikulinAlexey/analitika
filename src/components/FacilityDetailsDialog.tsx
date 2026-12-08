import { useState } from 'react';
import type { Facility } from '../types';
import type { Period, SaleRecord } from '../types/sales';
import { useIsMobile } from '../hooks/use-mobile';
import FacilityDetailsContent from './FacilityDetailsContent';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from './ui/dialog';
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
} from './ui/drawer';

interface Props {
  facility: Facility | null;
  regionName: string;
  records: SaleRecord[];
  period: Period;
  periods: string[];
  onPeriodChange: (period: Period) => void;
  onClose: () => void;
}

export default function FacilityDetailsDialog(props: Props) {
  const isMobile = useIsMobile();
  const { facility, onClose } = props;
  const [lastFacility, setLastFacility] = useState<Facility | null>(facility);
  if (facility && facility !== lastFacility) setLastFacility(facility);
  const displayedFacility = facility ?? lastFacility;
  if (!displayedFacility) return null;
  const content = <FacilityDetailsContent {...props} facility={displayedFacility} />;
  const handleOpenChange = (open: boolean) => {
    if (!open) onClose();
  };

  return isMobile ? (
    <Drawer open={Boolean(facility)} onOpenChange={handleOpenChange} direction="bottom">
      <DrawerContent className="facility-drawer">
        <DrawerTitle className="sr-only">{displayedFacility.name}</DrawerTitle>
        <DrawerDescription className="sr-only">{displayedFacility.address}</DrawerDescription>
        {content}
      </DrawerContent>
    </Drawer>
  ) : (
    <Dialog open={Boolean(facility)} onOpenChange={handleOpenChange}>
      <DialogContent className="facility-dialog" showCloseButton={false}>
        <DialogTitle className="sr-only">{displayedFacility.name}</DialogTitle>
        <DialogDescription className="sr-only">{displayedFacility.address}</DialogDescription>
        {content}
      </DialogContent>
    </Dialog>
  );
}
