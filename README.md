# guide
guide web site

## 네이버 지도 설정 (국내 지도)

국내 위치에서는 NAVER Maps JavaScript API v3로 지도를 표시하고, 해외이거나 키가 없으면 OpenStreetMap(Leaflet)으로 표시합니다.

1. [네이버 클라우드 플랫폼 콘솔](https://console.ncloud.com) → Services → Application Services → Maps → Application 등록
2. API 선택에서 **Dynamic Map** 체크
3. Web 서비스 URL에 `https://surf0123.github.io` 등록 (로컬 테스트 시 `http://localhost`도 추가)
4. 발급된 **Client ID**를 `app.js`의 `CONFIG.naverMapKeyId`에 입력
