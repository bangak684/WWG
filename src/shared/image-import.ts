import { IMAGE_LIMIT } from './attachments'

// 화면과 오류 기록에는 URL이나 서버 응답 원문 대신 같은 분류를 사용한다.
export const imageCauses = {
  imageAddress: ['가져올 수 없는 이미지 주소', '공개 HTTPS 이미지 주소를 사용하거나 원본 파일을 직접 첨부하세요.'],
  imageDenied: ['이미지 서버에서 접근 거부', '로그인이나 접근 권한이 필요할 수 있습니다. 브라우저에서 이미지를 복사해 붙여넣으세요.'],
  imageGone: ['이미지를 찾지 못했습니다', '링크가 만료됐거나 파일이 이동했을 수 있습니다. 새 주소로 다시 시도하세요.'],
  imagePage: ['이미지 대신 웹페이지가 열렸습니다', '브라우저에서 이미지 자체를 복사하거나 이미지 주소를 확인하세요.'],
  imageFormat: ['이미지 형식 또는 데이터 오류', '파일이 손상됐거나 지원하지 않는 형식입니다. PNG, JPEG 또는 WebP로 저장한 원본을 사용하세요.'],
  imageLarge: ['이미지 크기 초과', '한 장에 ' + IMAGE_LIMIT + ' 이하인 이미지를 선택하세요.'],
  imagePixels: ['이미지 해상도 초과', '6,400만 화소 이하로 줄인 뒤 다시 시도하세요.'],
  imageTimeout: ['이미지 다운로드 시간 초과', '연결을 확인하고 다시 시도하거나 원본 파일을 직접 첨부하세요.'],
  imageNetwork: ['이미지 서버 연결 실패', '네트워크와 이미지 주소를 확인하고 다시 시도하세요.'],
  imageServer: ['이미지 서버 응답 오류', '잠시 후 다시 시도하거나 브라우저에서 원본을 확인하세요.'],
} as const

export type ImageIssue = keyof typeof imageCauses
export type ImageImport = { data: string } | { problem: ImageIssue | 'cancelled' }
export function imageMessage(issue: ImageIssue) { return imageCauses[issue].join(' · ') }
