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
  records: SaleRecord[];
  period: Period;
  periods: string[];
  regionName?: string;
  onPeriodChange: (period: Period) => void;
  onClose: () => void;
}

export default function FacilityDetailsDialog(props: Props) {
  const isMobile = useIsMobile();
  const { facility, onClose } = props;
  if (!facility) return null;
  const content = <FacilityDetailsContent {...props} facility={facility} />;
  const handleOpenChange = (open: boolean) => {
    if (!open) onClose();
  };

  return isMobile ? (
    <Drawer open onOpenChange={handleOpenChange} direction="bottom">
      <DrawerContent className="facility-drawer">
        <DrawerTitle className="sr-only">{facility.name}</DrawerTitle>
        <DrawerDescription className="sr-only">{facility.address}</DrawerDescription>
        {content}
      </DrawerContent>
    </Drawer>
  ) : (
    <Dialog open onOpenChange={handleOpenChange}>
      <DialogContent className="facility-dialog" showCloseButton={false}>
        <DialogTitle className="sr-only">{facility.name}</DialogTitle>
        <DialogDescription className="sr-only">{facility.address}</DialogDescription>
        {content}
      </DialogContent>
    </Dialog>
  );
}
