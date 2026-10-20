export const INPAINT_SIZE=512;
const area=INPAINT_SIZE*INPAINT_SIZE;
const failure=message=>Object.assign(new Error(message),{code:'NEURAL_INPUT_INVALID'});

export function validateInpaintInput({pixels,mask,width,height}={}) {
  if(width!==INPAINT_SIZE||height!==INPAINT_SIZE)throw failure('AI texture patches must be 512 × 512 pixels.');
  if(!(pixels instanceof Uint8Array||pixels instanceof Uint8ClampedArray)||pixels.length!==area*4)throw failure('The AI texture patch has invalid RGBA pixels.');
  if(!(mask instanceof Uint8Array)||mask.length!==area)throw failure('The AI texture patch has an invalid mask.');
  let count=0;
  for(const value of mask){if(value!==0&&value!==1)throw failure('The AI texture mask must contain only zero and one.');count+=value;}
  if(count===area)throw failure('AI texture completion needs some visible source pixels.');
  return count;
}

/** Carve's published exporter accepts RGB NCHW [0,1], mask NCHW {0,1}. */
export function makeInpaintTensors(input) {
  const maskedPixels=validateInpaintInput(input),image=new Float32Array(area*3),mask=new Float32Array(area);
  for(let i=0;i<area;i++){image[i]=input.pixels[i*4]/255;image[area+i]=input.pixels[i*4+1]/255;image[area*2+i]=input.pixels[i*4+2]/255;mask[i]=input.mask[i];}
  return {image,mask,maskedPixels};
}

/** The pinned model's output is RGB NCHW [0,255], not normalized [0,1]. */
export function mergeInpaintOutput(input,output,dims) {
  validateInpaintInput(input);
  if(!output||output.length!==area*3||dims?.length!==4||dims[0]!==1||dims[1]!==3||dims[2]!==512||dims[3]!==512)throw Object.assign(new Error('The AI model returned an unexpected image shape.'),{code:'NEURAL_OUTPUT_INVALID'});
  const pixels=new Uint8ClampedArray(input.pixels);
  for(let i=0;i<area;i++){
    for(let channel=0;channel<3;channel++){
      const value=output[channel*area+i];
      if(!Number.isFinite(value))throw Object.assign(new Error('The AI model returned unreadable image pixels.'),{code:'NEURAL_OUTPUT_INVALID'});
      if(input.mask[i])pixels[i*4+channel]=Math.max(0,Math.min(255,Math.round(value)));
    }
    if(input.mask[i])pixels[i*4+3]=255;
  }
  return pixels;
}
