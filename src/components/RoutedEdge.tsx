import { createContext, useContext } from 'react';
import { BaseEdge, BezierEdge, type EdgeProps } from '@xyflow/react';
import type { EdgeRoute } from '../lib/edge-path';

/** The ways around, for the connections that a step would hide. */
export const Routes = createContext<ReadonlyMap<string, EdgeRoute>>(new Map());

export function RoutedEdge(props: EdgeProps): React.JSX.Element {
  const route = useContext(Routes).get(props.id);
  if (route === undefined) return <BezierEdge {...props} />;
  return (
    <BaseEdge
      id={props.id}
      path={route.path}
      labelX={route.x}
      labelY={route.y}
      label={props.label}
      {...(props.interactionWidth === undefined
        ? {}
        : { interactionWidth: props.interactionWidth })}
    />
  );
}
