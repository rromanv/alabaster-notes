import { flatFieldNormalizePixels } from './pixels'

const scope: {
  onmessage: ((event: MessageEvent<ImageData>) => void) | null
  postMessage: (image: ImageData, options: StructuredSerializeOptions) => void
} = self
scope.onmessage = ({ data: image }) => {
  flatFieldNormalizePixels(image.data, image.width, image.height)
  scope.postMessage(image, { transfer: [image.data.buffer] })
}
