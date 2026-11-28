// Recebe PCM estéreo intercalado em Float32 e mantém uma fila circular limitada.
// A fila evita crescimento ilimitado de memória quando o consumidor fica atrasado.
class PCMProcessor extends AudioWorkletProcessor {
    constructor() {
        super();

        this.capacityFrames = 48000 * 2; // até 2 segundos
        this.buffer = new Float32Array(this.capacityFrames * 2);
        this.readFrame = 0;
        this.writeFrame = 0;
        this.availableFrames = 0;

        this.port.onmessage = ({ data }) => {
            const samples = data?.samples;
            if (!(samples instanceof Float32Array) || samples.length < 2) return;

            let frames = Math.floor(samples.length / 2);
            let startSample = 0;

            // Se um pacote sozinho exceder a capacidade, preserva apenas o trecho final.
            if (frames > this.capacityFrames) {
                startSample = (frames - this.capacityFrames) * 2;
                frames = this.capacityFrames;
            }

            // Descarta os frames mais antigos para limitar a latência e a memória.
            const overflow = Math.max(0, this.availableFrames + frames - this.capacityFrames);
            this.readFrame = (this.readFrame + overflow) % this.capacityFrames;
            this.availableFrames -= overflow;

            for (let frame = 0; frame < frames; frame++) {
                const target = this.writeFrame * 2;
                const source = startSample + frame * 2;
                this.buffer[target] = samples[source];
                this.buffer[target + 1] = samples[source + 1];
                this.writeFrame = (this.writeFrame + 1) % this.capacityFrames;
            }

            this.availableFrames += frames;
        };
    }

    process(_inputs, outputs) {
        const output = outputs[0];
        if (!output || output.length === 0) return true;

        const left = output[0];
        const right = output[1] || null;

        for (let frame = 0; frame < left.length; frame++) {
            if (this.availableFrames > 0) {
                const source = this.readFrame * 2;
                left[frame] = this.buffer[source];
                if (right) right[frame] = this.buffer[source + 1];
                this.readFrame = (this.readFrame + 1) % this.capacityFrames;
                this.availableFrames--;
            } else {
                left[frame] = 0;
                if (right) right[frame] = 0;
            }
        }

        return true;
    }
}

registerProcessor('pcm-processor', PCMProcessor);
