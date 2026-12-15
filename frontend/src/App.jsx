import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import {
  GeoJSON,
  LayerGroup,
  LayersControl,
  MapContainer,
  TileLayer,
  ZoomControl,
} from "react-leaflet";

import L from "leaflet";

import CurrentLocation from "./components/map/CurrentLocation";
import { FindHereButton } from "./components/map/MapControls";
import {
  FitBounds,
  MapInstanceCapture,
  NearMeLoader,
  SearchParcelsLoader,
} from "./components/map/MapDataLoaders";
import MapSheetBoundaryLayer from "./components/map/MapSheetBoundaryLayer";
import MapSheetTilesLayer from "./components/map/MapSheetTilesLayer";
import MapSheetTilesLoader from "./components/map/MapSheetTilesLoader";
import RanhThonOverlayLoader from "./components/map/RanhThonOverlayLoader";
import ParcelInfoPanel from "./components/parcel/ParcelInfoPanel";
import DangNhapXa from "./components/auth/DangNhapXa";
import { dinhViThua, getXaList } from "./services/parcelService";
import { getRanhGioiThonAllCached, getRanhGioiXaCached } from "./services/ranhThonService";
import { searchBanDoNen } from "./services/mapSheetService";
import { getQuyHoachThua, laAdmin, mauLoaiQuyHoach } from "./services/quyHoachService";
import {
  DU_AN_COLOR,
  DU_AN_LABEL,
  GCN_COLOR,
  GCN_LABEL,
  GROUP_COLORS,
  GROUP_LABELS,
  NEAR_ME_TARGET,
  NGOAI_DS_COLOR,
  NGOAI_DS_LABEL,
  THAM_CHIEU_KG_COLOR,
  THAM_CHIEU_KG_LABEL,
  NONG_LAM_TRUONG_COLOR,
  NONG_LAM_TRUONG_LABEL,
  THUA_TRUNG_COLOR,
  THUA_TRUNG_LABEL,
  SELECTED_COLOR,
  TO_CHUC_STRIPE_CSS,
  NHOM3_TRONG_DS_LABEL,
  TO_CHUC_STRIPE_LABEL,
  VIEWPORT_SEARCH_TARGET,
  getGroupKey,
  getParcelFillColor,
  getRanhXaColor,
  getToChucStripePattern,
  isNgoaiDsGuiXa,
  isNhom3TrongDsGuiXa,
  isToChucChuaPhanLoai,
} from "./utils/constants";
import { featureKey } from "./utils/geometry";

// Kiểu vẽ lớp "Ranh giới thôn": màu theo xã (4 màu, xã giáp nhau khác màu —
// xem RANH_XA_COLORS). Nền rất nhạt để vẫn đọc được màu phân loại thửa bên
// dưới; viền đậm để nhận ra ranh. Để ở module (hàm cố định) để GeoJSON không
// setStyle lại mỗi lần App render.
function ranhThonStyle(feature) {
  const mauXa = getRanhXaColor(feature.properties);
  const daTo = Number.isInteger(feature.properties?.mau);
  return {
    color: mauXa,
    weight: daTo ? 3 : 2,
    opacity: 1,
    dashArray: daTo ? null : "6 4",
    fillColor: mauXa,
    fillOpacity: daTo ? 0.12 : 0,
  };
}

// Lớp "Ranh giới xã" (102 xã/phường): CHỈ vẽ viền (fill: false) để không
// che/chặn bấm thửa đất bên dưới — rê chuột lên viền mới hiện tên xã.
function ranhXaStyle(feature) {
  return {
    color: getRanhXaColor(feature.properties),
    weight: 3.5,
    opacity: 0.95,
    fill: false,
  };
}

function ranhXaOnEachFeature(feature, layer) {
  const p = feature.properties || {};
  const ten = [p.loai, p.ten_xa].filter(Boolean).join(" ");
  layer.bindTooltip(`${ten}${p.ma_xa ? ` (${p.ma_xa})` : ""}`, { sticky: true });
}

const OSM_TILE_URL ="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png";
const GOOGLE_SUBDOMAINS = ["mt0", "mt1", "mt2", "mt3"];
const GOOGLE_HYBRID_URL = "https://{s}.google.com/vt/lyrs=y&x={x}&y={y}&z={z}";
const GOOGLE_SATELLITE_URL = "https://{s}.google.com/vt/lyrs=s&x={x}&y={y}&z={z}";

// Esri: chính chủ, miễn phí cho ứng dụng phi thương mại.
const ESRI_IMAGERY_URL =
  "https://server.arcgisonline.com/ArcGIS/rest/services/" +
  "World_Imagery/MapServer/tile/{z}/{y}/{x}";

// CARTO Dark Matter: nền đường phố tối màu (dữ liệu OSM), làm nổi lớp thửa.
const CARTO_DARK_URL = "https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png";

// Nới khung quanh phạm vi dữ liệu để không sót thửa nằm sát mép, đơn vị độ.
const EXTENT_PADDING = 0.01;
// Quy hoạch theo thửa khi chọn nhiều thửa: tối đa số thửa tải/tô, số request song song.
const QH_TOI_DA_THUA = 300;
const QH_SONG_SONG = 6;

export default function App({ onNavigateTools, onNavigateNhom4 }) {
  const [data, setData] = useState(null);
  const [selected, setSelected] = useState(null);
  // Chọn nhiều thửa: giữ Ctrl/Shift khi bấm để thêm/bỏ; `selected` là thửa
  // vừa bấm (hiện ở panel), `selectedIds` là toàn bộ tập đã chọn.
  const [selectedIds, setSelectedIds] = useState(() => new Set());
  const [onlySelected, setOnlySelected] = useState(false);
  // Quy hoạch cắt theo thửa (chỉ admin): cache id thửa -> { loading, data, error }
  // dùng chung cho thửa đang mở panel và mọi thửa đang chọn (Ctrl/Shift).
  const quyHoachCacheRef = useRef(new Map());
  const [quyHoachTick, setQuyHoachTick] = useState(0);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [meta, setMeta] = useState({ loaded: 0 });
  const [focusTick, setFocusTick] = useState(0);
  const layerRef = useRef(null);
  const ranhThonLayerRef = useRef(null);

  // Instance bản đồ Leaflet, để các nút ở header (ngoài MapContainer) vẫn
  // gọi được map.getBounds()/fitBounds()...
  const [mapInstance, setMapInstance] = useState(null);

  // Ẩn header + sidebar trên điện thoại để xem trọn bản đồ (chỉ có tác
  // dụng ở màn hình hẹp, xem styles.css @media max-width: 760px).
  const [uiHidden, setUiHidden] = useState(false);

  // Độ mờ (fillOpacity) lớp phủ thửa đất — kéo slider 0-100%, mặc định 70%.
  const [parcelOpacity, setParcelOpacity] = useState(0.7);
  // Bật/tắt khung ghi chú màu trên bản đồ — nhớ lựa chọn theo trình duyệt.
  const [legendOpen, setLegendOpen] = useState(() => {
    try {
      return localStorage.getItem("legendOpen") !== "0";
    } catch {
      return true;
    }
  });
  const toggleLegend = () => {
    setLegendOpen((open) => {
      try {
        localStorage.setItem("legendOpen", open ? "0" : "1");
      } catch {
        // localStorage có thể bị chặn — chỉ không nhớ được lựa chọn.
      }
      return !open;
    });
  };

  // Leaflet cache kích thước container, không tự phát hiện đổi kích thước
  // do CSS (ẩn header/sidebar) — phải tự gọi invalidateSize() sau khi
  // layout ổn định, nếu không nửa bản đồ mới lộ ra sẽ trống trơn.
  useEffect(() => {
    if (!mapInstance) return;
    const frame = window.requestAnimationFrame(() => mapInstance.invalidateSize());
    return () => window.cancelAnimationFrame(frame);
  }, [uiHidden, mapInstance]);

  // "Quanh vị trí của tôi": biết vị trí GPS ngay khi có (kể cả tự động lúc
  // mở trang), nhưng chỉ thật sự tải thửa đất khi người dùng bấm nút.
  const [myPosition, setMyPosition] = useState(null);
  const [nearMeRequest, setNearMeRequest] = useState(null);

  // Bộ lọc tra cứu: mã xã (bắt buộc), nhóm, số tờ, số thửa.
  const [xaOptions, setXaOptions] = useState([]);
  const [xaError, setXaError] = useState("");
  const [maXa, setMaXa] = useState("");
  const [xaQuery, setXaQuery] = useState("");
  const [xaDropdownOpen, setXaDropdownOpen] = useState(false);
  const [nhom, setNhom] = useState([]);
  // Lọc riêng trong nhóm "Chưa phân loại": ẩn thửa thuộc nhóm đất tổ chức
  // (TMD, SKC...) — chỉ còn Nhóm 3 thật sự (hộ gia đình/cá nhân) cần nhập
  // biểu. Lọc client-side sau khi tải (xem `filtered` bên dưới), vì server
  // chỉ biết lọc theo phan_loai_ke_hoach_2959 (Nhóm 1/2/DEFAULT), không
  // biết khái niệm "đất tổ chức" — khi bật, vẫn phải tải nhóm DEFAULT về.
  const [chiNhom3TrongDsGuiXa, setChiNhom3TrongDsGuiXa] = useState(false);
  const [soTo, setSoTo] = useState("");
  const [soThua, setSoThua] = useState("");
  const [submittedFilters, setSubmittedFilters] = useState(null);
  const [filtersOpen, setFiltersOpen] = useState(true);
  // Tìm nhanh theo tọa độ Google Maps / mã định danh thửa (02/12/2026).
  const [viTriQuery, setViTriQuery] = useState("");
  const [viTriLoading, setViTriLoading] = useState(false);
  const [viTriMsg, setViTriMsg] = useState("");

  // Đóng/mở bộ lọc cũng đổi chiều cao vùng bản đồ trên điện thoại
  // (.shell.filtersCollapsed, xem styles.css) — cùng lý do phải tự gọi
  // invalidateSize() như trên, nếu không nửa bản đồ mới lộ ra sẽ trống.
  useEffect(() => {
    if (!mapInstance) return;
    const frame = window.requestAnimationFrame(() => mapInstance.invalidateSize());
    return () => window.cancelAnimationFrame(frame);
  }, [filtersOpen, mapInstance]);

  // Ranh giới thôn: CHỈ tải khi thật sự cần — lúc chọn 1 xã ở bộ lọc (cần
  // cho dropdown "Thôn" bên dưới) hoặc lúc bật lớp "Ranh giới thôn" trên
  // bản đồ (RanhThonOverlayLoader báo qua onNeed) — KHÔNG còn tải ngay lúc
  // mở trang như trước. Lớp bản đồ này mặc định tắt và phần lớn người dùng
  // chỉ xem/tra cứu theo bbox, không bao giờ chọn xã hay bật lớp này, nên
  // tải sẵn mỗi lần mở trang là lãng phí — góp phần vào sự cố CPU Supabase
  // cao (xem chú thích ranh_gioi_thon_cache trong supabase/schema.sql).
  //
  // ranhThonLoadedRef chặn gọi lại vô ích trong 1 phiên <App> (vd chọn xã
  // RỒI bật lớp bản đồ chỉ cần tải 1 lần) — getRanhGioiThonAllCached() vẫn
  // có cache module-level riêng (sống qua các lần <App> mount lại) nên dù
  // ref này reset về false ở mount mới, phần lớn lần gọi vẫn không tốn
  // request mạng thật.
  const [ranhThonData, setRanhThonData] = useState({ type: "FeatureCollection", features: [] });
  const ranhThonLoadedRef = useRef(false);
  // Không dùng để huỷ request (network dùng chung qua cache module-level,
  // huỷ ở đây sẽ huỷ nhầm request mà 1 nơi gọi khác đang chờ) — chỉ để
  // chặn setState sau khi <App> đã unmount.
  const ranhThonMountedRef = useRef(true);
  useEffect(() => {
    // PHẢI đặt lại true ở đây (không chỉ ở giá trị khởi tạo useRef) — React
    // StrictMode (dev) mount/unmount/remount 1 lần lúc tải trang: cleanup
    // chạy đặt false, nhưng nếu mount lại không đặt về true, cờ này kẹt
    // false vĩnh viễn, khiến MỌI setRanhThonData() sau đó (dù fetch vẫn
    // chạy đúng, vẫn 200) bị chặn im lặng — bản đồ không bao giờ hiện ranh
    // giới thôn. Bug có sẵn, trước đây không lộ vì luôn deploy bản build
    // production (Vercel tự tắt StrictMode double-invoke), chỉ lộ ra khi
    // chạy thẳng qua Vite dev server (không build) như hiện tại.
    ranhThonMountedRef.current = true;
    return () => {
      ranhThonMountedRef.current = false;
    };
  }, []);

  const ensureRanhThonLoaded = useCallback(() => {
    if (ranhThonLoadedRef.current) return;
    ranhThonLoadedRef.current = true;

    getRanhGioiThonAllCached()
      .then((result) => {
        if (!ranhThonMountedRef.current) return;
        setRanhThonData(result || { type: "FeatureCollection", features: [] });
      })
      .catch(() => {
        if (!ranhThonMountedRef.current) return;
        setRanhThonData({ type: "FeatureCollection", features: [] });
        ranhThonLoadedRef.current = false; // lỗi thì cho phép thử lại ở lần cần kế tiếp
      });
  }, []);

  useEffect(() => {
    if (maXa) ensureRanhThonLoaded();
  }, [maXa, ensureRanhThonLoaded]);

  // Ranh giới xã: chỉ tải khi người dùng bật lớp (mặc định tắt).
  const ranhXaLayerRef = useRef(null);
  const [ranhXaData, setRanhXaData] = useState(null);
  const ranhXaLoadedRef = useRef(false);
  const ensureRanhXaLoaded = useCallback(() => {
    if (ranhXaLoadedRef.current) return;
    ranhXaLoadedRef.current = true;
    getRanhGioiXaCached()
      .then((result) => {
        if (ranhThonMountedRef.current) setRanhXaData(result);
      })
      .catch(() => {
        ranhXaLoadedRef.current = false;
      });
  }, []);

  // Danh sách thôn của xã đang chọn trong bộ lọc (không phải xã đã tra
  // cứu) — suy ra thẳng từ ranhThonData đã tải sẵn, không gọi thêm API.
  // Rỗng thì không hiện bộ lọc thôn (xã đó chưa có dữ liệu ranh).
  const thonOptionsForXa = useMemo(() => {
    if (!maXa) return [];
    const names = ranhThonData.features
      .filter((f) => f.properties?.ma_xa === maXa)
      .map((f) => f.properties.ten_thon);
    return [...new Set(names)].sort((a, b) => a.localeCompare(b, "vi"));
  }, [ranhThonData, maXa]);

  const [tenThon, setTenThon] = useState("");

  useEffect(() => {
    setTenThon("");
  }, [maXa]);

  // Bản đồ nền (raster DGN): danh sách tờ giao khung nhìn hiện tại, tự tải
  // lại khi pan/zoom (xem MapSheetTilesLoader) — độc lập với bộ lọc tra
  // cứu thửa đất.
  const [banDoNenSheets, setBanDoNenSheets] = useState([]);
  const [banDoNenOpacity, setBanDoNenOpacity] = useState(0.75);
  const [banDoNenSearchError, setBanDoNenSearchError] = useState("");
  // Các tờ bản đồ nền (ready) của xã đang chọn ở ô "Xã / phường" — đổ vào
  // dropdown "Tờ bản đồ nền" ngay bên dưới. banDoNenSheetChoice: so_to
  // đang chọn ("" = tất cả tờ của xã).
  const [banDoNenXaSheets, setBanDoNenXaSheets] = useState([]);
  const [banDoNenSheetChoice, setBanDoNenSheetChoice] = useState("");
  // Khi khác rỗng: lớp "Bản đồ địa chính" bị ghim vào tờ đã chọn (không tự
  // tải theo khung nhìn nữa). MapSheetTilesLoader vẫn lọc lại theo khung
  // nhìn trước khi vẽ.
  const [banDoNenFilterMaXa, setBanDoNenFilterMaXa] = useState("");
  const [banDoNenPinnedSheets, setBanDoNenPinnedSheets] = useState([]);
  const [banDoNenLayerOn, setBanDoNenLayerOn] = useState(false);
  // Lớp "Bản đồ địa chính" đang bật nhưng zoom < MIN_LOAD_ZOOM (không tải tờ nào).
  const [banDoNenZoomTooLow, setBanDoNenZoomTooLow] = useState(false);
  // Lớp "Bản đồ đăng ký" (thông tin người đăng ký lúc đo đạc, ảnh nền trong
  // suốt) — cùng cơ chế tải theo khung nhìn như "Bản đồ địa chính", chỉ
  // chế độ xem tự do (không ghim theo xã), nằm giữa lớp địa chính và lớp
  // thửa (giảm độ mờ thửa để nhìn xuyên xuống).
  const [banDoDangKySheets, setBanDoDangKySheets] = useState([]);
  const [banDoDangKyLayerOn, setBanDoDangKyLayerOn] = useState(false);
  const [banDoDangKyZoomTooLow, setBanDoDangKyZoomTooLow] = useState(false);

  // Đổi xã ở ô chính -> nạp lại danh sách tờ bản đồ nền của xã đó.
  useEffect(() => {
    setBanDoNenSheetChoice("");
    setBanDoNenSearchError("");
    if (!maXa) {
      setBanDoNenXaSheets([]);
      return;
    }
    const controller = new AbortController();
    searchBanDoNen({ maXa }, { signal: controller.signal })
      .then((result) => {
        const feats = (result?.features || []).filter(
          (f) => f.properties?.trang_thai === "ready" && f.properties?.tile_url,
        );
        // so_to giờ là text (có tờ kèm tên địa phương cũ, VD "ttmdrak12")
        // -> so sánh chuỗi kiểu numeric để số thuần vẫn sắp đúng thứ tự.
        feats.sort((a, b) =>
          String(a.properties.so_to ?? "").localeCompare(
            String(b.properties.so_to ?? ""),
            undefined,
            { numeric: true, sensitivity: "base" },
          ),
        );
        setBanDoNenXaSheets(feats);
      })
      .catch((fetchError) => {
        if (fetchError.name !== "AbortError") setBanDoNenXaSheets([]);
      });
    return () => controller.abort();
  }, [maXa]);

  // Chọn 1 tờ (hoặc "" = tất cả tờ của xã) -> ghim lớp bản đồ nền vào đó
  // và phóng tới.
  const applyBanDoNenFilter = useCallback(
    (soToChoice) => {
      if (!maXa || banDoNenXaSheets.length === 0) return;
      const picked = soToChoice
        ? banDoNenXaSheets.filter(
            (f) => String(f.properties.so_to) === String(soToChoice),
          )
        : banDoNenXaSheets;
      if (picked.length === 0) return;
      setBanDoNenPinnedSheets(picked);
      setBanDoNenFilterMaXa(maXa);
      setBanDoNenSearchError("");
      if (mapInstance) {
        const bounds = L.geoJSON({
          type: "FeatureCollection",
          features: picked,
        }).getBounds();
        if (bounds.isValid()) {
          mapInstance.fitBounds(bounds, { padding: [30, 30], maxZoom: 18 });
        }
      }
    },
    [maXa, banDoNenXaSheets, mapInstance],
  );

  const handleClearBanDoNenFilter = useCallback(() => {
    setBanDoNenFilterMaXa("");
    setBanDoNenPinnedSheets([]);
    setBanDoNenSheets([]);
    setBanDoNenSheetChoice("");
    setBanDoNenSearchError("");
  }, []);

  // Đổi xã tra cứu mà lớp bản đồ nền đang ghim theo xã cũ -> bỏ ghim cho
  // dropdown "Tờ bản đồ nền" và bản đồ khớp nhau.
  useEffect(() => {
    if (banDoNenFilterMaXa && banDoNenFilterMaXa !== maXa) {
      setBanDoNenFilterMaXa("");
      setBanDoNenPinnedSheets([]);
      setBanDoNenSheets([]);
    }
  }, [maXa, banDoNenFilterMaXa]);

  // Đánh dấu lần tìm gần nhất là bấm nút "Tìm thửa quanh đây" (theo khung
  // nhìn bản đồ), để phân biệt với tra cứu theo mã xã / định vị GPS.
  const [viewportSearchActive, setViewportSearchActive] = useState(false);

  useEffect(() => {
    const controller = new AbortController();

    getXaList({ signal: controller.signal })
      .then((result) => setXaOptions(result?.items || []))
      .catch((fetchError) => {
        if (fetchError.name !== "AbortError") setXaError(fetchError.message);
      });

    return () => controller.abort();
  }, []);

  const xaNameByCode = useMemo(() => {
    const map = {};
    xaOptions.forEach(({ ma_xa, ten_xa }) => {
      if (ma_xa) map[ma_xa] = ten_xa || ma_xa;
    });
    return map;
  }, [xaOptions]);
  // Tooltip ranh thôn đọc tên xã qua ref (bindTooltip chỉ chạy 1 lần lúc vẽ).
  const xaNameByCodeRef = useRef(xaNameByCode);
  xaNameByCodeRef.current = xaNameByCode;

  const filteredXaOptions = useMemo(() => {
    const keyword = xaQuery.trim().toLocaleLowerCase("vi");
    if (!keyword) return xaOptions;

    return xaOptions.filter(
      ({ ma_xa, ten_xa }) =>
        (ten_xa || "").toLocaleLowerCase("vi").includes(keyword) ||
        (ma_xa || "").toLocaleLowerCase("vi").includes(keyword),
    );
  }, [xaOptions, xaQuery]);

  const handleSelectXa = useCallback((code, name) => {
    setMaXa(code);
    setXaQuery(name || code);
    setXaDropdownOpen(false);
  }, []);

  const handleToggleNhom = useCallback((code) => {
    setNhom((current) =>
      current.includes(code)
        ? current.filter((value) => value !== code)
        : [...current, code],
    );
  }, []);

  // Nhóm thật sự gửi lên server: backend chỉ biết NHÓM 1/NHÓM 2/DEFAULT,
  // không lọc theo danh sách gửi xã — bật chiNhom3TrongDsGuiXa vẫn phải
  // tải cả nhóm DEFAULT về rồi lọc bớt ở "filtered" bên dưới.
  const requestNhom = useMemo(() => {
    if (chiNhom3TrongDsGuiXa && !nhom.includes("DEFAULT")) {
      return [...nhom, "DEFAULT"];
    }
    return nhom;
  }, [nhom, chiNhom3TrongDsGuiXa]);

  const handleData = useCallback((result) => setData(result), []);
  const handleLoading = useCallback((value) => setLoading(value), []);
  const handleError = useCallback((message) => setError(message), []);
  const handleMeta = useCallback((value) => setMeta(value), []);

  const handleSearch = useCallback(() => {
    if (!maXa) return;

    setSelected(null);
    setSelectedIds(new Set());
    setOnlySelected(false);
    setQuery("");
    setNearMeRequest(null);
    setViewportSearchActive(false);
    setSubmittedFilters({
      maXa,
      nhom: requestNhom,
      chiTrongDsGuiXa: chiNhom3TrongDsGuiXa,
      soTo: soTo.trim(),
      soThua: soThua.trim(),
      tenThon: tenThon || "",
    });
    setFiltersOpen(false);
  }, [maXa, requestNhom, chiNhom3TrongDsGuiXa, soTo, soThua, tenThon]);

  // Nhập "vĩ độ, kinh độ" (hoặc "kinh độ, vĩ độ"), dán link Google Maps, hoặc
  // mã định danh thửa -> backend tìm thửa chứa điểm đó -> tra cứu đúng thửa
  // (xã + tờ + thửa) như bấm Tra cứu, panel thông tin tự mở vì ra 1 thửa.
  const handleDinhVi = useCallback(async () => {
    const q = viTriQuery.trim();
    if (!q) return;
    setViTriLoading(true);
    setViTriMsg("");
    try {
      const res = await dinhViThua(q);
      const thua = res?.thua;
      if (!thua) {
        setViTriMsg("Không có thửa đất nào tại vị trí này (trong bán kính ~50 m).");
        if (mapInstance && res?.lat) mapInstance.setView([res.lat, res.lng], 18);
        return;
      }
      setViTriMsg(
        thua.chua_diem
          ? `${thua.ten_xa || thua.ma_xa}: tờ ${thua.so_to}, thửa ${thua.so_thua}`
          : `Điểm không nằm trong thửa nào — thửa gần nhất cách ${thua.cach_m} m: ` +
              `${thua.ten_xa || thua.ma_xa}, tờ ${thua.so_to}, thửa ${thua.so_thua}`,
      );
      setMaXa(thua.ma_xa);
      setXaQuery(thua.ten_xa || thua.ma_xa);
      setXaDropdownOpen(false);
      setNhom([]);
      setChiNhom3TrongDsGuiXa(false);
      setTenThon("");
      setSoTo(String(thua.so_to));
      setSoThua(String(thua.so_thua));
      setSelected(null);
      setSelectedIds(new Set());
      setOnlySelected(false);
      setQuery("");
      setNearMeRequest(null);
      setViewportSearchActive(false);
      setSubmittedFilters({
        maXa: thua.ma_xa,
        nhom: [],
        chiTrongDsGuiXa: false,
        soTo: String(thua.so_to),
        soThua: String(thua.so_thua),
        tenThon: "",
      });
      setFiltersOpen(false);
    } catch (err) {
      setViTriMsg(err.message || "Không tìm được");
    } finally {
      setViTriLoading(false);
    }
  }, [viTriQuery, mapInstance]);

  const handleNearMe = useCallback(() => {
    if (!myPosition) return;

    setSelected(null);
    setSelectedIds(new Set());
    setOnlySelected(false);
    setQuery("");
    setSubmittedFilters(null);
    setViewportSearchActive(false);
    setFiltersOpen(false);
    setNearMeRequest({
      ...myPosition,
      nhom: requestNhom,
      chiTrongDsGuiXa: chiNhom3TrongDsGuiXa,
      tick: Date.now(),
    });
  }, [myPosition, requestNhom, chiNhom3TrongDsGuiXa]);

  // Gọi trước khi FindHereButton bắt đầu tải, để dọn các trạng thái tra cứu
  // khác (mã xã / định vị GPS) và đánh dấu chế độ hiện tại là "quanh đây".
  const handleFindHereStart = useCallback(() => {
    setSelected(null);
    setSelectedIds(new Set());
    setOnlySelected(false);
    setQuery("");
    setSubmittedFilters(null);
    setNearMeRequest(null);
    setViewportSearchActive(true);
    setFiltersOpen(false);
  }, []);

  const handleResetFilters = useCallback(() => {
    setMaXa("");
    setXaQuery("");
    setXaDropdownOpen(false);
    setNhom([]);
    setSoTo("");
    setSoThua("");
    setSubmittedFilters(null);
    setNearMeRequest(null);
    setViewportSearchActive(false);
    setFiltersOpen(true);
    setSelected(null);
    setSelectedIds(new Set());
    setOnlySelected(false);
    setQuery("");
    setData(null);
    setError("");
    setMeta({ loaded: 0 });
  }, []);

  const handleSelectParcel = useCallback((feature, additive = false) => {
    setSelectedIds((prev) => {
      const next = additive ? new Set(prev) : new Set();
      if (additive && next.has(feature.id)) next.delete(feature.id);
      else next.add(feature.id);
      return next;
    });
    setSelected((prevSel) =>
      // Ctrl/Shift bấm lại đúng thửa đang mở panel = bỏ chọn -> đóng panel.
      additive && prevSel?.id === feature.id
        ? null
        : { id: feature.id, feature, ...feature.properties },
    );
    setFocusTick((value) => value + 1);
  }, []);

  const handleClearSelection = useCallback(() => {
    setSelectedIds(new Set());
    setOnlySelected(false);
    setSelected(null);
  }, []);

  // Tra cứu (bộ lọc / quanh đây / quét viewport) ra ĐÚNG 1 thửa -> tự mở
  // luôn panel thông tin thửa đó, đỡ phải bấm thêm lần nữa trên điện
  // thoại. Nhiều thửa thì vẫn để người dùng tự bấm chọn như bình thường —
  // chỉ set lúc data đổi (kết quả tra cứu mới), không đụng khi lọc/tìm
  // kiếm phía client (query, onlySelected) chỉ thu hẹp "filtered".
  useEffect(() => {
    if (!data || data.features.length !== 1) return;
    const feature = data.features[0];
    setSelectedIds(new Set([feature.id]));
    setSelected({ id: feature.id, feature, ...feature.properties });
    setFocusTick((value) => value + 1);
  }, [data]);

  const filtered = useMemo(() => {
    if (!data) return null;

    let features = data.features;

    // "Nhóm 3 (trong danh sách gửi xã, chưa có dữ liệu)": server không lọc
    // nên đã tải cả nhóm DEFAULT về (xem requestNhom) — lọc bớt ở đây. Tick
    // ô này thì luôn lọc, kể cả khi đang chọn "Chưa phân loại": nếu không,
    // thửa đã nhập biểu (xanh dương) vẫn hiện dù đã chọn "chưa có dữ liệu".
    if (chiNhom3TrongDsGuiXa) {
      features = features.filter(
        (f) =>
          getGroupKey(f.properties?.dong_bo?.phan_loai_ke_hoach_2959) !== "DEFAULT" ||
          isNhom3TrongDsGuiXa(f.properties),
      );
    }

    // "Chỉ hiện thửa đã chọn": tắt hẳn các thửa ngoài tập đã chọn.
    if (onlySelected && selectedIds.size > 0) {
      features = features.filter((f) => selectedIds.has(f.id));
    }

    const keyword = query.trim().toLocaleLowerCase("vi");
    if (keyword) {
      features = features.filter(({ properties: p }) =>
        [
          p.so_to,
          p.so_thua,
          `${p.so_to}/${p.so_thua}`,
          p.ma_xa,
          xaNameByCode[p.ma_xa],
          p.muc_dich_su_dung,
        ]
          .filter((value) => value !== null && value !== undefined)
          .some((value) =>
            String(value).toLocaleLowerCase("vi").includes(keyword),
          ),
      );
    }

    return features === data.features ? data : { ...data, features };
  }, [data, query, xaNameByCode, onlySelected, selectedIds, chiNhom3TrongDsGuiXa]);

  const selectedFeature = selected?.feature || null;

  // Thửa đang mở panel + mọi thửa đang chọn (Ctrl/Shift) -> nếu là tài khoản
  // quản trị thì tải phần quy hoạch từng thửa (GET /api/quy-hoach/thua/<id>,
  // cache theo id, tối đa QH_SONG_SONG request cùng lúc) để bản đồ tô màu
  // toàn bộ và panel cộng gộp. Người khác không gọi (backend cũng trả 403).
  const selectedId = selected?.id ?? null;
  const quyHoachIds = useMemo(() => {
    const ids = new Set(selectedIds);
    if (selectedId !== null) ids.add(selectedId);
    return [...ids].slice(0, QH_TOI_DA_THUA);
  }, [selectedIds, selectedId]);
  const laQuanTri = selectedId !== null || selectedIds.size > 0 ? laAdmin() : false;

  useEffect(() => {
    if (!laQuanTri) return undefined;
    const cache = quyHoachCacheRef.current;
    // Thửa lần trước tải lỗi thì thử lại khi tập chọn đổi.
    const canTai = quyHoachIds.filter((id) => !cache.has(id) || cache.get(id).error);
    if (!canTai.length) return undefined;
    canTai.forEach((id) => cache.set(id, { loading: true, data: null, error: "" }));
    setQuyHoachTick((t) => t + 1);
    const hangDoi = [...canTai];
    const chay = async () => {
      while (hangDoi.length) {
        const id = hangDoi.shift();
        try {
          const d = await getQuyHoachThua(id);
          cache.set(id, { loading: false, data: d, error: "" });
        } catch (err) {
          cache.set(id, { loading: false, data: null, error: err?.message || "Lỗi tải quy hoạch" });
        }
        // Luôn báo cập nhật (kể cả khi tập chọn đã đổi) — request đang chạy
        // vẫn ghi vào cache dùng chung, không bị huỷ.
        setQuyHoachTick((t) => t + 1);
      }
    };
    for (let i = 0; i < Math.min(QH_SONG_SONG, canTai.length); i += 1) chay();
    return undefined;
  }, [quyHoachIds, laQuanTri]);

  // Thửa đang mở panel.
  const quyHoach = useMemo(() => {
    if (!laQuanTri || selectedId === null) return null;
    return quyHoachCacheRef.current.get(selectedId) || { loading: true, data: null, error: "" };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [laQuanTri, selectedId, quyHoachTick]);

  // Cộng gộp theo loại đất quy hoạch cho toàn bộ thửa đang chọn (>= 2 thửa).
  const quyHoachTongHop = useMemo(() => {
    if (!laQuanTri || quyHoachIds.length < 2) return null;
    const cache = quyHoachCacheRef.current;
    const nhom = new Map();
    let tongDt = 0;
    let daTai = 0;
    quyHoachIds.forEach((id) => {
      const e = cache.get(id);
      if (!e || e.loading) return;
      daTai += 1;
      if (!e.data) return;
      tongDt += Number(e.data.dien_tich_hinh_the || 0);
      (e.data.phan || []).forEach((p) => {
        const k = p.loai_dat || "";
        const cur = nhom.get(k) || { loai_dat: p.loai_dat, ten_loai: p.ten_loai, ten_nhom: p.ten_nhom, nguon: p.nguon, dien_tich: 0, so_thua: 0 };
        cur.dien_tich += Number(p.dien_tich || 0);
        cur.so_thua += 1;
        nhom.set(k, cur);
      });
    });
    const phan = [...nhom.values()]
      .map((x) => ({ ...x, ty_le: tongDt ? (x.dien_tich / tongDt) * 100 : null }))
      .sort((x, y) => (!x.loai_dat) - (!y.loai_dat) || y.dien_tich - x.dien_tich);
    return {
      so_thua: quyHoachIds.length,
      da_tai: daTai,
      bi_cat: selectedIds.size + (selectedId !== null && !selectedIds.has(selectedId) ? 1 : 0) > QH_TOI_DA_THUA,
      loading: daTai < quyHoachIds.length,
      data: { co_quy_hoach: phan.some((x) => x.loai_dat), dien_tich_hinh_the: tongDt, phan },
      error: "",
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [laQuanTri, quyHoachIds, quyHoachTick]);

  const quyHoachGeoJson = useMemo(() => {
    if (!laQuanTri) return null;
    const cache = quyHoachCacheRef.current;
    const features = [];
    quyHoachIds.forEach((id) => {
      (cache.get(id)?.data?.phan || []).forEach((p, i) => {
        features.push({
          type: "Feature",
          id: `qh-${id}-${i}`,
          geometry: p.geometry,
          properties: { loai_dat: p.loai_dat, ten_loai: p.ten_loai, dien_tich: p.dien_tich, ty_le: p.ty_le },
        });
      });
    });
    return features.length ? { type: "FeatureCollection", features } : null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [laQuanTri, quyHoachIds, quyHoachTick]);

  const style = useCallback(
    (feature) => {
      const inSet = selectedIds.has(feature.id);
      const isPrimary = feature.id === selected?.id;

      // Thửa đất tổ chức (TMD, SKC...) chưa thuộc Nhóm 1/2 — tô xám sọc đỏ
      // thay vì xám trơn để dễ rà soát riêng. CanvasPattern (không phải
      // string) vẫn gán được vào fillColor vì Leaflet canvas renderer gán
      // thẳng options.fillColor vào ctx.fillStyle.
      // Thửa không có trong danh sách gửi xã thì giữ màu gần đen (đè lên sọc).
      const stripePattern =
        !inSet && !isNgoaiDsGuiXa(feature.properties) && isToChucChuaPhanLoai(feature.properties)
          ? getToChucStripePattern()
          : null;

      return {
        color: inSet ? "#ffffff" : "#334155",
        // Thửa vừa bấm (mở panel) viền dày nhất; các thửa cùng tập đã
        // chọn dày vừa; còn lại mảnh.
        weight: isPrimary ? 4 : inSet ? 3 : 1.5,
        fillColor: inSet
          ? SELECTED_COLOR
          : stripePattern || getParcelFillColor(feature.properties),
        // Slider "Độ mờ thửa đất" điều khiển lớp chưa chọn; thửa đã
        // chọn luôn đậm hơn một chút (+0.2) để vẫn nổi bật, tối đa 1.
        fillOpacity: inSet
          ? Math.min(1, parcelOpacity + 0.2)
          : parcelOpacity,
      };
    },
    [selectedIds, selected, parcelOpacity],
  );

  const onEachFeature = useCallback(
    (feature, layer) => {
      const p = feature.properties;

      layer.bindTooltip(`Tờ ${p.so_to} · Thửa ${p.so_thua}`, {
        sticky: true,
        direction: "top",
      });

      layer.on("click", (event) => {
        const oe = event.originalEvent;
        // Giữ Ctrl / Shift (hoặc Cmd trên Mac) khi bấm để chọn thêm/bỏ.
        handleSelectParcel(
          feature,
          Boolean(oe && (oe.shiftKey || oe.ctrlKey || oe.metaKey)),
        );
      });
    },
    [handleSelectParcel],
  );

  useEffect(() => {
    const layer = layerRef.current;
    if (!layer) return;

    layer.clearLayers();

    if (filtered) {
      layer.addData(filtered);
      layer.setStyle(style);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- chỉ tạo lại
    // layer khi đổi dữ liệu; đổi style một mình (kéo slider độ mờ, chọn
    // thửa) đã có effect setStyle() riêng bên dưới, không cần clear+addData
    // lại toàn bộ (tốn, giật khi kéo slider).
  }, [filtered]);

  // Áp style riêng (không clear+addData) mỗi khi style đổi — mượt hơn khi
  // kéo slider độ mờ hoặc đổi thửa đang chọn.
  useEffect(() => {
    const layer = layerRef.current;
    if (!layer) return;
    layer.setStyle(style);
  }, [style]);

  // Ranh giới thôn: PHẢI cập nhật bằng clearLayers()+addData() giống layer
  // "Thửa đất" ở trên, KHÔNG remount qua key — nếu remount, Leaflet coi đây
  // là 1 layer hoàn toàn mới và không tự thêm lại vào bản đồ (mất trạng
  // thái đã tick trong LayersControl), dữ liệu tải đúng nhưng bản đồ không
  // hiện gì (đã gặp thực tế: bật lớp trước rồi dữ liệu mới tải xong sau).
  useEffect(() => {
    const layer = ranhThonLayerRef.current;
    if (!layer) return;
    layer.clearLayers();
    if (ranhThonData?.features?.length) {
      layer.addData(ranhThonData);
    }
  }, [ranhThonData]);

  // Cùng lý do như ranh thôn: clearLayers()+addData(), không remount.
  useEffect(() => {
    const layer = ranhXaLayerRef.current;
    if (!layer) return;
    layer.clearLayers();
    if (ranhXaData?.features?.length) layer.addData(ranhXaData);
  }, [ranhXaData]);

  const shownCount = filtered?.features?.length ?? 0;
  const isFiltering = query.trim().length > 0;
  const hasActiveQuery = Boolean(
    submittedFilters || nearMeRequest || viewportSearchActive,
  );

  return (
    <main
      className={`shell${uiHidden ? " uiHidden" : ""}${
        !filtersOpen ? " filtersCollapsed" : ""
      }`}
    >
      <header className="topbar">
        <div className="brandMark">GIS</div>
        <div className="topbarTitle">
          <h1>Bản đồ phân loại thửa đất</h1>
          <p>VN-2000 Đắk Lắk</p>
        </div>
        <div className="count">
          <strong>{shownCount.toLocaleString("vi-VN")}</strong>
          <span>
            {!hasActiveQuery
              ? "chưa tra cứu"
              : isFiltering && meta.loaded > shownCount
                ? `/ ${meta.loaded.toLocaleString("vi-VN")} thửa`
                : "thửa hiển thị"}
          </span>
        </div>

        <FindHereButton
          map={mapInstance}
          nhom={requestNhom}
          onBeforeSearch={handleFindHereStart}
          onData={handleData}
          onLoading={handleLoading}
          onError={handleError}
          onMeta={handleMeta}
        />

        <DangNhapXa />

        <a
          className="backLink"
          href="/tools"
          onClick={(event) => {
            event.preventDefault();
            onNavigateTools?.();
          }}
        >
          ⚙ Công cụ
        </a>
      </header>

      <section className="workspace">
        <aside className="sidebar">
          <div className="filterHeader">
            <div>
              <strong>Bộ lọc dữ liệu</strong>
              <span>Chọn điều kiện rồi bấm Tra cứu</span>
            </div>

            {hasActiveQuery && (
              <button
                type="button"
                className="filterToggle"
                onClick={() => setFiltersOpen((value) => !value)}
              >
                {filtersOpen ? "Ẩn bộ lọc" : "Đổi bộ lọc"}
              </button>
            )}
          </div>

          {!filtersOpen && submittedFilters && (
            <div className="filterSummary">
              <span className="tag">
                {xaNameByCode[submittedFilters.maXa] || submittedFilters.maXa}
              </span>
              {submittedFilters.nhom?.map((code) => (
                <span key={code} className="tag">
                  {code === "DEFAULT" && submittedFilters.chiTrongDsGuiXa
                    ? NHOM3_TRONG_DS_LABEL
                    : GROUP_LABELS[code] || code}
                </span>
              ))}
              {submittedFilters.soTo && (
                <span className="tag">Tờ {submittedFilters.soTo}</span>
              )}
              {submittedFilters.soThua && (
                <span className="tag">Thửa {submittedFilters.soThua}</span>
              )}
            </div>
          )}

          {!filtersOpen && nearMeRequest && (
            <div className="filterSummary">
              <span className="tag">📍 Quanh vị trí của bạn</span>
              {nearMeRequest.nhom?.map((code) => (
                <span key={code} className="tag">
                  {code === "DEFAULT" && nearMeRequest.chiTrongDsGuiXa
                    ? NHOM3_TRONG_DS_LABEL
                    : GROUP_LABELS[code] || code}
                </span>
              ))}
            </div>
          )}

          {!filtersOpen && viewportSearchActive && (
            <div className="filterSummary">
              <span className="tag">🔍 Quanh khu vực bản đồ</span>
              {requestNhom.map((code) => (
                <span key={code} className="tag">
                  {code === "DEFAULT" && chiNhom3TrongDsGuiXa
                    ? NHOM3_TRONG_DS_LABEL
                    : GROUP_LABELS[code] || code}
                </span>
              ))}
            </div>
          )}

          {filtersOpen && (
            <>
              <label>Nhóm (áp dụng cho cả 2 cách tìm bên dưới, có thể chọn nhiều)</label>
              <div className="nhomCheckboxes">
                {Object.keys(GROUP_LABELS).map((code) => (
                  <label key={code} className="nhomCheckbox">
                    <input
                      type="checkbox"
                      checked={nhom.includes(code)}
                      onChange={() => handleToggleNhom(code)}
                    />
                    {GROUP_LABELS[code]}
                  </label>
                ))}

                <label className="nhomCheckbox" title="Chỉ hiện thửa xã còn phải đi thu thập — không hiện thửa đã nhập biểu và thửa đã loại ra (thuộc dự án, nông lâm trường, chồng đè, thửa vụn...)">
                  <input
                    type="checkbox"
                    checked={chiNhom3TrongDsGuiXa}
                    onChange={() => setChiNhom3TrongDsGuiXa((v) => !v)}
                  />
                  {NHOM3_TRONG_DS_LABEL}
                </label>
              </div>

              <button
                type="button"
                className="nearMeButton"
                onClick={handleNearMe}
                disabled={!myPosition || loading}
              >
                📍 Xem ~{NEAR_ME_TARGET.toLocaleString("vi-VN")} thửa quanh vị trí của tôi
              </button>

              {!myPosition && (
                <div className="nearMeHint">Đang chờ định vị GPS…</div>
              )}

              <div className="filterDivider">
                <span>hoặc lọc theo mã xã</span>
              </div>

              <label htmlFor="filterMaXa">Xã / phường</label>
              <div className="comboBox">
                <input
                  id="filterMaXa"
                  type="text"
                  className="filterInput"
                  autoComplete="off"
                  value={xaQuery}
                  placeholder="Nhập tên xã/phường để tìm…"
                  onChange={(event) => {
                    setXaQuery(event.target.value);
                    setMaXa("");
                    setXaDropdownOpen(true);
                  }}
                  onFocus={() => setXaDropdownOpen(true)}
                  onBlur={() => setXaDropdownOpen(false)}
                />

                {xaDropdownOpen && (
                  <div className="comboBoxList">
                    {filteredXaOptions.length === 0 ? (
                      <div className="comboBoxEmpty">
                        Không tìm thấy xã/phường
                      </div>
                    ) : (
                      filteredXaOptions.map(({ ma_xa, ten_xa }) => (
                        <div
                          key={ma_xa}
                          className={`comboBoxItem${
                            ma_xa === maXa ? " active" : ""
                          }`}
                          onMouseDown={(event) => {
                            event.preventDefault();
                            handleSelectXa(ma_xa, ten_xa);
                          }}
                        >
                          {ten_xa || ma_xa}
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>

              {thonOptionsForXa.length > 0 && (
                <div>
                  <label htmlFor="filterTenThon">Thôn</label>
                  <select
                    id="filterTenThon"
                    className="filterInput"
                    value={tenThon}
                    onChange={(event) => setTenThon(event.target.value)}
                  >
                    <option value="">-- Tất cả thôn --</option>
                    {thonOptionsForXa.map((ten) => (
                      <option key={ten} value={ten}>
                        {ten}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="filterRow">
                <div>
                  <label htmlFor="filterSoTo">Số tờ</label>
                  <input
                    id="filterSoTo"
                    className="filterInput"
                    inputMode="numeric"
                    value={soTo}
                    onChange={(event) => setSoTo(event.target.value)}
                    placeholder="VD: 12"
                  />
                </div>

                <div>
                  <label htmlFor="filterSoThua">Số thửa</label>
                  <input
                    id="filterSoThua"
                    className="filterInput"
                    inputMode="numeric"
                    value={soThua}
                    onChange={(event) => setSoThua(event.target.value)}
                    placeholder="VD: 34"
                  />
                </div>
              </div>

              <div className="filterActions">
                <button
                  type="button"
                  className="searchButton"
                  onClick={handleSearch}
                  disabled={!maXa || loading}
                >
                  Tra cứu
                </button>

                {hasActiveQuery && (
                  <button
                    type="button"
                    className="resetButton"
                    onClick={handleResetFilters}
                  >
                    Xóa lọc
                  </button>
                )}
              </div>

              <div className="filterDivider">
                <span>hoặc tìm theo Google Maps</span>
              </div>
              <div>
                <label htmlFor="filterViTri">Tọa độ / link Google Maps / mã định danh thửa</label>
                <input
                  id="filterViTri"
                  className="filterInput"
                  value={viTriQuery}
                  onChange={(event) => setViTriQuery(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") handleDinhVi();
                  }}
                  placeholder="VD: 12.6801, 108.0412 hoặc w6kb4s35hdzz"
                />
              </div>
              <div className="filterActions">
                <button
                  type="button"
                  className="searchButton"
                  onClick={handleDinhVi}
                  disabled={!viTriQuery.trim() || viTriLoading}
                >
                  {viTriLoading ? "Đang tìm…" : "Tìm thửa"}
                </button>
              </div>
              {viTriMsg && <div className="filterHint">{viTriMsg}</div>}

              {/* Không cần trên điện thoại — ưu tiên bản đồ lớn để xác định
                  vị trí thửa, xem @media (max-width: 760px) trong styles.css. */}
              <div className="banDoNenFilterSection">
                <div className="filterDivider">
                  <span>bản đồ nền</span>
                </div>

                {!maXa ? (
                  <div className="nearMeHint">
                    Chọn xã / phường ở trên để xem bản đồ nền của xã đó.
                  </div>
                ) : banDoNenXaSheets.length === 0 ? (
                  <div className="nearMeHint">Xã này chưa có bản đồ nền.</div>
                ) : (
                  <>
                    <label htmlFor="banDoNenTo">Tờ bản đồ nền</label>
                    <select
                      id="banDoNenTo"
                      className="filterInput"
                      value={banDoNenSheetChoice}
                      onChange={(event) => {
                        const value = event.target.value;
                        setBanDoNenSheetChoice(value);
                        applyBanDoNenFilter(value);
                      }}
                    >
                      <option value="">
                        — Tất cả tờ ({banDoNenXaSheets.length}) —
                      </option>
                      {banDoNenXaSheets.map((feature) => {
                        const p = feature.properties;
                        const displayName = String(p.ghi_chu || "").trim();
                        return (
                          <option key={p.id} value={p.so_to}>
                            {displayName || `Tờ ${p.so_to}`}
                          </option>
                        );
                      })}
                    </select>

                    {banDoNenFilterMaXa && (
                      <div className="filterActions">
                        <button
                          type="button"
                          className="resetButton"
                          onClick={handleClearBanDoNenFilter}
                          title="Bỏ lọc, cho lớp bản đồ nền tự tải theo khung nhìn"
                        >
                          Bỏ lọc bản đồ nền
                        </button>
                      </div>
                    )}
                  </>
                )}

                {banDoNenSearchError && (
                  <div className="notice error">{banDoNenSearchError}</div>
                )}

                {banDoNenFilterMaXa && !banDoNenLayerOn && (
                  <div className="notice">
                    Đã chọn bản đồ nền của xã{" "}
                    {xaNameByCode[banDoNenFilterMaXa] || banDoNenFilterMaXa}. Bật lớp
                    “Bản đồ địa chính” (góc phải bản đồ) để xem.
                  </div>
                )}
              </div>
            </>
          )}

          {xaError && (
            <div className="notice error">
              <strong>Không tải được danh sách mã xã</strong>
              <span>{xaError}</span>
            </div>
          )}

          {loading && (
            <div className="notice">
              {meta.loaded > 0
                ? `Đang tải… ${meta.loaded.toLocaleString("vi-VN")} thửa`
                : "Đang tra cứu…"}
            </div>
          )}

          {!loading && !error && !hasActiveQuery && (
            <div className="filterPlaceholder">
              <div>☷</div>
              <strong>Chưa tra cứu</strong>
              <span>
                Bấm "Xem thửa quanh vị trí của tôi", hoặc chọn mã xã (và nhóm,
                số tờ, số thửa nếu cần) rồi bấm Tra cứu để xem thửa đất.
              </span>
            </div>
          )}

          {!loading &&
            !error &&
            hasActiveQuery &&
            shownCount === 0 &&
            !isFiltering && (
              <div className="notice">
                <strong>Không tìm thấy thửa nào</strong>
                <span>
                  {submittedFilters
                    ? "Hãy đổi mã xã, nhóm, số tờ hoặc số thửa rồi tra cứu lại."
                    : viewportSearchActive
                      ? "Không có thửa đất nào quanh khu vực bản đồ đang xem."
                      : "Không có thửa đất nào quanh vị trí của bạn."}
                </span>
              </div>
            )}

          {error && (
            <div className="notice error">
              <strong>Chưa kết nối được dữ liệu</strong>
              <span>{error}</span>
            </div>
          )}

          {/* Trên điện thoại ẩn hẳn (xem @media max-width:760px trong
              styles.css) — chọn thửa bằng cách bấm thẳng trên bản đồ, danh
              sách text chiếm chỗ mà không cần thiết khi màn hình nhỏ. */}
          {data && (
            <div className="resultsListSection">
              <label htmlFor="search">Lọc nhanh trong kết quả</label>

              <div className="searchBox">
                <span>⌕</span>

                <input
                  id="search"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="Số tờ, số thửa, mã xã, loại đất…"
                />

                {query && (
                  <button type="button" onClick={() => setQuery("")}>
                    ×
                  </button>
                )}
              </div>

              <div className="parcelListHeader">
                Danh sách thửa ({shownCount.toLocaleString("vi-VN")})
              </div>

              <div className="parcelList">
                {filtered.features.length === 0 ? (
                  <div className="parcelListEmpty">
                    Không có thửa nào khớp bộ lọc nhanh.
                  </div>
                ) : (
                  filtered.features.map((feature) => {
                    const p = feature.properties;
                    const isActive = selectedIds.has(feature.id);

                    return (
                      <button
                        key={featureKey(feature)}
                        type="button"
                        className={`parcelListItem${isActive ? " active" : ""}`}
                        onClick={(event) =>
                          handleSelectParcel(
                            feature,
                            event.ctrlKey || event.shiftKey || event.metaKey,
                          )
                        }
                      >
                        <span
                          className="parcelListDot"
                          style={
                            !isNgoaiDsGuiXa(p) && isToChucChuaPhanLoai(p)
                              ? { background: TO_CHUC_STRIPE_CSS }
                              : { backgroundColor: getParcelFillColor(p) }
                          }
                        />
                        <span className="parcelListLabel">
                          Tờ {p.so_to} · Thửa {p.so_thua}
                        </span>
                        <span className="parcelListXa">
                          {xaNameByCode[p.ma_xa] || p.ma_xa}
                        </span>
                      </button>
                    );
                  })
                )}
              </div>
            </div>
          )}
        </aside>

        <div className="mapWrap">
          <button
            type="button"
            className="uiToggleButton"
            onClick={() => setUiHidden((value) => !value)}
            title={uiHidden ? "Hiện thanh công cụ" : "Ẩn thanh công cụ"}
          >
            {uiHidden ? "☰" : "✕"}
          </button>

          {/* Trên điện thoại, sau khi tra cứu ẩn hẳn sidebar (xem
              @media max-width:760px trong styles.css) để bản đồ chiếm
              trọn màn hình — nút nổi này là cách duy nhất mở lại bộ lọc
              lúc đó. Desktop/tablet không cần vì sidebar vẫn luôn hiện. */}
          {hasActiveQuery && !filtersOpen && (
            <button
              type="button"
              className="filtersToggleButton"
              onClick={() => setFiltersOpen(true)}
              title="Mở lại bộ lọc"
            >
              🔎 Bộ lọc
            </button>
          )}

          {/* Cùng điều kiện với nút "Bộ lọc" ở trên — landLegend (góc dưới
              trái) dễ bị panel thông tin thửa (bottom-sheet) che mất trên
              điện thoại, nên khi đang tra cứu đưa thanh độ mờ thửa đất ra
              đây, dạng dọc, ngay trên nút "Vị trí của tôi" (.locateButton).
              Dùng chung state parcelOpacity với thanh trong landLegend
              (chỉ 1 cái hiện tại 1 thời điểm qua CSS, id khác nhau để
              tránh trùng id). */}
          {hasActiveQuery && !filtersOpen && (
            <div className="parcelOpacityFloating">
              <span className="parcelOpacityValue">
                {Math.round(parcelOpacity * 100)}%
              </span>
              <input
                id="parcelOpacityMobile"
                type="range"
                min="0"
                max="100"
                value={Math.round(parcelOpacity * 100)}
                onChange={(event) =>
                  setParcelOpacity(Number(event.target.value) / 100)
                }
                aria-label="Độ mờ thửa đất"
                aria-orientation="vertical"
              />
            </div>
          )}

          <MapContainer
            center={[12.67, 108.05]}
            zoom={15}
            zoomControl={false}
            className="map"
            // Canvas thay cho SVG: vẽ hàng nghìn polygon vẫn mượt.
            preferCanvas
          >
            <SearchParcelsLoader
              filters={submittedFilters}
              onData={handleData}
              onLoading={handleLoading}
              onError={handleError}
              onMeta={handleMeta}
            />

            <NearMeLoader
              request={nearMeRequest}
              onData={handleData}
              onLoading={handleLoading}
              onError={handleError}
              onMeta={handleMeta}
            />

            <MapSheetTilesLoader
              onData={setBanDoNenSheets}
              filterMaXa={banDoNenFilterMaXa}
              pinnedSheets={banDoNenPinnedSheets}
              onEnabledChange={setBanDoNenLayerOn}
              onZoomTooLow={setBanDoNenZoomTooLow}
            />

            <MapSheetTilesLoader
              onData={setBanDoDangKySheets}
              onEnabledChange={setBanDoDangKyLayerOn}
              onZoomTooLow={setBanDoDangKyZoomTooLow}
              overlayName="Bản đồ đăng ký"
              loai="dang_ky"
              pane="banDoDangKyPane"
              paneZIndex={260}
            />

            <RanhThonOverlayLoader onNeed={ensureRanhThonLoaded} />
            <RanhThonOverlayLoader onNeed={ensureRanhXaLoaded} overlayName="Ranh giới xã" />

            <MapInstanceCapture onReady={setMapInstance} />

            <CurrentLocation onPosition={setMyPosition} />

            <ZoomControl position="bottomright" />

            <LayersControl position="topright">
              <LayersControl.BaseLayer name="OpenStreetMap">
                <TileLayer
                  url={OSM_TILE_URL}
                  minZoom={0}
                  maxZoom={19}
                  attribution="&copy; OpenStreetMap contributors"
                />
              </LayersControl.BaseLayer>

              <LayersControl.BaseLayer name="Đường phố tối màu">
                <TileLayer
                  url={CARTO_DARK_URL}
                  subdomains="abcd"
                  minZoom={0}
                  maxZoom={21}
                  maxNativeZoom={20}
                  attribution="&copy; OpenStreetMap contributors &copy; CARTO"
                />
              </LayersControl.BaseLayer>

              <LayersControl.BaseLayer checked name="Vệ tinh (Google)">
                <TileLayer
                  url={GOOGLE_HYBRID_URL}
                  subdomains={GOOGLE_SUBDOMAINS}
                  minZoom={0}
                  maxZoom={21}
                  maxNativeZoom={20}
                  attribution="&copy; Google"
                />
              </LayersControl.BaseLayer>

              <LayersControl.BaseLayer name="Vệ tinh trần (Google)">
                <TileLayer
                  url={GOOGLE_SATELLITE_URL}
                  subdomains={GOOGLE_SUBDOMAINS}
                  minZoom={0}
                  maxZoom={21}
                  maxNativeZoom={20}
                  attribution="&copy; Google"
                />
              </LayersControl.BaseLayer>

              <LayersControl.BaseLayer name="Vệ tinh (Esri)">
                <TileLayer
                  url={ESRI_IMAGERY_URL}
                  minZoom={0}
                  maxZoom={19}
                  attribution="&copy; Esri, Maxar, Earthstar Geographics"
                />
              </LayersControl.BaseLayer>

              <LayersControl.Overlay checked name="Thửa đất">
                <GeoJSON
                  ref={layerRef}
                  data={{ type: "FeatureCollection", features: [] }}
                  style={style}
                  onEachFeature={onEachFeature}
                />
              </LayersControl.Overlay>

              <LayersControl.Overlay name="Ranh giới xã">
                <GeoJSON
                  ref={ranhXaLayerRef}
                  data={{ type: "FeatureCollection", features: [] }}
                  style={ranhXaStyle}
                  onEachFeature={ranhXaOnEachFeature}
                />
              </LayersControl.Overlay>

              <LayersControl.Overlay name="Ranh giới thôn">
                <GeoJSON
                  ref={ranhThonLayerRef}
                  data={{ type: "FeatureCollection", features: [] }}
                  style={ranhThonStyle}
                  onEachFeature={(feature, layer) => {
                    const p = feature.properties || {};
                    if (p.ten_thon || p.ma_xa) {
                      // Hàm (không phải chuỗi) để luôn lấy tên xã mới nhất —
                      // danh sách xã có thể tải xong SAU khi lớp này vẽ.
                      layer.bindTooltip(
                        () => {
                          const tenXa = xaNameByCodeRef.current?.[p.ma_xa] || p.ma_xa || "";
                          return [p.ten_thon, tenXa].filter(Boolean).join(" — ");
                        },
                        { sticky: true },
                      );
                    }
                  }}
                />
              </LayersControl.Overlay>

              <LayersControl.Overlay name="Bản đồ địa chính">
                <LayerGroup>
                  <MapSheetTilesLayer sheets={banDoNenSheets} opacity={banDoNenOpacity} />
                  <MapSheetBoundaryLayer sheets={banDoNenSheets} />
                </LayerGroup>
              </LayersControl.Overlay>

              <LayersControl.Overlay name="Bản đồ đăng ký">
                <LayerGroup>
                  <MapSheetTilesLayer sheets={banDoDangKySheets} opacity={1} pane="banDoDangKyPane" />
                </LayerGroup>
              </LayersControl.Overlay>
            </LayersControl>

            {quyHoachGeoJson && (
              <GeoJSON
                key={`qh-${quyHoachTick}-${quyHoachIds.join(",")}`}
                data={quyHoachGeoJson}
                interactive={false}
                style={(f) => ({
                  color: "#111827",
                  weight: 1,
                  dashArray: f.properties.loai_dat ? null : "4 3",
                  fillColor: mauLoaiQuyHoach(f.properties.loai_dat),
                  fillOpacity: f.properties.loai_dat ? 0.75 : 0.25,
                })}
              />
            )}

            <FitBounds focusFeature={selectedFeature} focusTick={focusTick} />
          </MapContainer>

          {selectedIds.size > 0 && (
            <div className="selectionBar">
              <span>
                Đã chọn <strong>{selectedIds.size}</strong> thửa
              </span>
              <label className="selectionBarToggle">
                <input
                  type="checkbox"
                  checked={onlySelected}
                  onChange={(event) => setOnlySelected(event.target.checked)}
                />
                Chỉ hiện thửa đã chọn
              </label>
              <button type="button" onClick={handleClearSelection}>
                Bỏ chọn
              </button>
            </div>
          )}

          <div className="mapHint">
            Bấm ranh thửa để xem thông tin · giữ Ctrl/Shift để chọn nhiều thửa
          </div>

          <div className={`landLegend${legendOpen ? "" : " collapsed"}`}>
            <button
              type="button"
              className="legendToggle"
              onClick={toggleLegend}
              aria-expanded={legendOpen}
              title={legendOpen ? "Ẩn ghi chú" : "Hiện ghi chú"}
            >
              <strong>Ghi chú</strong>
              <em>{legendOpen ? "▾ Ẩn" : "▸ Hiện"}</em>
            </button>

            {["NHÓM 1", "NHÓM 2"].map((code) => (
              <div key={code}>
                <span style={{ backgroundColor: GROUP_COLORS[code] }} />
                <label>{GROUP_LABELS[code]}</label>
              </div>
            ))}

            <div>
              <span style={{ backgroundColor: THAM_CHIEU_KG_COLOR }} />
              <label>{THAM_CHIEU_KG_LABEL}</label>
            </div>

            <div>
              <span style={{ backgroundColor: GCN_COLOR }} />
              <label>{GCN_LABEL}</label>
            </div>

            <div>
              <span style={{ backgroundColor: DU_AN_COLOR }} />
              <label>{DU_AN_LABEL}</label>
            </div>

            <div>
              <span style={{ backgroundColor: NONG_LAM_TRUONG_COLOR }} />
              <label>{NONG_LAM_TRUONG_LABEL}</label>
            </div>

            <div>
              <span style={{ backgroundColor: THUA_TRUNG_COLOR }} />
              <label>{THUA_TRUNG_LABEL}</label>
            </div>

            <div>
              <span style={{ backgroundColor: NGOAI_DS_COLOR }} />
              <label>{NGOAI_DS_LABEL}</label>
            </div>

            <div>
              <span style={{ backgroundColor: GROUP_COLORS.DEFAULT }} />
              <label>{GROUP_LABELS.DEFAULT}</label>
            </div>

            <div>
              <span style={{ background: TO_CHUC_STRIPE_CSS }} />
              <label>{TO_CHUC_STRIPE_LABEL}</label>
            </div>

            <div className="opacitySlider">
              <label htmlFor="parcelOpacity">
                Độ mờ thửa đất
                <span>{Math.round(parcelOpacity * 100)}%</span>
              </label>
              <input
                id="parcelOpacity"
                type="range"
                min="0"
                max="100"
                value={Math.round(parcelOpacity * 100)}
                onChange={(event) =>
                  setParcelOpacity(Number(event.target.value) / 100)
                }
              />
            </div>

            {banDoNenLayerOn && banDoNenZoomTooLow && (
              <p style={{ margin: "8px 0 0", color: "#b45309", fontSize: 12 }}>
                Phóng to thêm để xem bản đồ địa chính.
              </p>
            )}
            {banDoDangKyLayerOn && banDoDangKyZoomTooLow && (
              <p style={{ margin: "8px 0 0", color: "#b45309", fontSize: 12 }}>
                Phóng to thêm để xem bản đồ đăng ký.
              </p>
            )}

            <div className="opacitySlider banDoNenOpacitySlider">
              <label htmlFor="banDoNenOpacity">
                Độ mờ bản đồ nền
                <span>{Math.round(banDoNenOpacity * 100)}%</span>
              </label>
              <input
                id="banDoNenOpacity"
                type="range"
                min="0"
                max="100"
                value={Math.round(banDoNenOpacity * 100)}
                onChange={(event) =>
                  setBanDoNenOpacity(Number(event.target.value) / 100)
                }
              />
            </div>
          </div>

          <ParcelInfoPanel
            parcel={selected}
            feature={selectedFeature}
            xaNameByCode={xaNameByCode}
            onClose={() => setSelected(null)}
            onZoom={() => setFocusTick((value) => value + 1)}
            onNhapNhom4={onNavigateNhom4}
            quyHoach={quyHoach}
            quyHoachTongHop={quyHoachTongHop}
          />
        </div>
      </section>
    </main>
  );
}
