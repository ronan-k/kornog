/**
 * uPlot started with the capped pixel ratio. The order of the imports matters: they run one after
 * the other without a pause, so nothing else on the page sees the capped value.
 */
import './chart-ratio-on';
import uPlot from 'uplot';
import './chart-ratio-off';
import 'uplot/dist/uPlot.min.css';

export default uPlot;
