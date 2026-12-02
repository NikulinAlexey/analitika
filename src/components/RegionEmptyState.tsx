import { MapPinned } from 'lucide-react';

interface Props {
  regionName: string;
  mapEnabled: boolean;
  onOpenData: () => void;
}

export default function RegionEmptyState({ regionName, mapEnabled, onOpenData }: Props) {
  return (
    <div className="region-empty" role="status">
      <MapPinned size={38} aria-hidden="true" />
      <h2>{mapEnabled ? 'В файле географии нет районов' : 'Карта для региона ещё не подключена'}</h2>
      <p>
        {mapEnabled
          ? `Проверьте GeoJSON региона «${regionName}» и коды территорий в конфигурации.`
          : `Продажи региона «${regionName}» уже доступны во вкладке «Данные». Для карты добавьте GeoJSON, справочник объектов и параметры в regions.json.`}
      </p>
      <button type="button" onClick={onOpenData}>Открыть данные региона</button>
    </div>
  );
}
